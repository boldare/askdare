/**
 * The dashboard's read handlers (ADR-0032, decisions 5 and 9). Core has checked access and parsed
 * the body; each handler validates its input, asks the store one of its fixed queries and answers
 * with the JSON of `wire.ts`. Store IDs never leave the server: conversations and cursors are sealed
 * with the request's `seal` (decision 8).
 */
import type {
  AdminDashboardHandler,
  AdminDashboardRequest,
  AdminDays,
  AdminHandoffCounts,
  AdminRange,
  AdminRole,
  AdminTranscriptRecord,
} from '@boldare/askdare';
import type {
  WireBotDay,
  WireConversation,
  WireDays,
  WireModelDay,
  WirePage,
  WireRating,
  WireTokens,
  WireTranscript,
  WireVersion,
  WireVersions,
} from './wire';

/**
 * What one model costs, per million tokens, in the app's own currency. `cachedInput` is the price
 * of input tokens read from the prompt cache, and `cacheWrite` the price of input tokens written to
 * it. Without its price, each costs as much as other input.
 */
export interface AdminModelPrice {
  readonly input: number;
  readonly cachedInput?: number | undefined;
  readonly cacheWrite?: number | undefined;
  readonly output: number;
}

/** Prices by model ID, as the model is reported (the configured model if none answered). */
export type AdminPrices = Readonly<Record<string, AdminModelPrice>>;

/**
 * What OpenAI's hosted tools cost per call, in the app's own currency, apart from their tokens
 * (those are in the model's usage). Only web search so far.
 */
export interface AdminToolPrices {
  /** Per 1,000 web search calls, as OpenAI's pricing page gives it. */
  readonly webSearch?: { readonly per1000Calls: number } | undefined;
}

type Usage = AdminDays['turns'][number]['usage'];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** ADR-0039's version names; `default` is one. */
const VERSION = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_TEXT = 200;
const MAX_REF = 4096;
/** The UTC day of a record, as the store's daily rows name it. */
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/**
 * The model that wrote each record of a transcript, from the store's daily rows: transcript records
 * name none (ADR-0045, decision 4). Only when one model answered for the record's version that day;
 * with several, it can't be told. Best effort: a transcript without the models still shows.
 */
async function transcriptModels(
  { store, signal }: AdminDashboardRequest,
  records: readonly AdminTranscriptRecord[],
): Promise<(record: AdminTranscriptRecord) => { readonly model?: string }> {
  const [first] = records;
  const last = records.at(-1);
  let rows: AdminDays['turns'] = [];
  if (first && last) {
    try {
      const range = { from: dayOf(first.at), to: dayOf(last.at), bot: first.bot };
      rows = (await store.days({ ...range, source: 'all' }, signal)).turns;
    } catch (error) {
      if (signal.aborted) throw error;
    }
  }
  return ({ at, version = 'default' }) => {
    const own = rows.filter(
      (row) => row.day === dayOf(at) && (row.version ?? 'default') === version,
    );
    const [model, ...others] = new Set(own.map((row) => row.model));
    return model !== undefined && others.length === 0 ? { model } : {};
  };
}

/** Prefix of sealed cursors, so a cursor can't pass for a conversation reference. */
const CURSOR = 'askdare-admin-cursor\u0000';
const DEFAULT_LIMIT = 20;

/** An error core answers by its `code` (ADR-0032 contract with the console). */
class DashboardError extends Error {
  override readonly name: 'DashboardError' = 'DashboardError';
  readonly code: 'invalid_input' | 'not_found';
  constructor(code: 'invalid_input' | 'not_found', message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string): DashboardError => new DashboardError('invalid_input', message);

type Input = Readonly<Record<string, unknown>>;

function object(input: unknown): Input {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw invalid('The request must be a JSON object.');
  }
  return input as Input;
}

function text(input: Input, name: string, max = MAX_TEXT): string | undefined {
  const value = input[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw invalid(`${name} must be a string of 1 to ${max} characters.`);
  }
  return value;
}

function oneOf<const T extends string>(
  input: Input,
  name: string,
  values: readonly T[],
): T | undefined {
  const value = input[name];
  if (value === undefined) return undefined;
  if (!values.includes(value as T)) throw invalid(`${name} must be one of ${values.join(', ')}.`);
  return value as T;
}

/**
 * The day range: `from` and `to` as `YYYY-MM-DD`; the store checks the span. A prompt `version`
 * needs the `bot` it belongs to (ADR-0039). Playground turns are left out.
 */
function range(input: Input): AdminRange {
  const from = text(input, 'from');
  const to = text(input, 'to');
  if (from === undefined || to === undefined || !DAY.test(from) || !DAY.test(to)) {
    throw invalid('from and to must be YYYY-MM-DD.');
  }
  const bot = text(input, 'bot');
  const version = text(input, 'version');
  if (version !== undefined && (bot === undefined || !VERSION.test(version))) {
    throw invalid('version must be a version name, with the bot it belongs to.');
  }
  return {
    from,
    to,
    ...(bot === undefined ? {} : { bot }),
    ...(version === undefined ? {} : { version }),
    source: 'chat',
  };
}

function limit(input: Input): number {
  const value = input['limit'] ?? DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
    throw invalid('limit must be an integer from 1 to 100.');
  }
  return value;
}

async function openCursor(
  input: Input,
  request: AdminDashboardRequest,
): Promise<string | undefined> {
  const sealed = text(input, 'cursor', MAX_REF);
  if (sealed === undefined) return undefined;
  const cursor = await request.open(sealed);
  if (cursor === undefined || !cursor.startsWith(CURSOR)) throw invalid('Unknown cursor.');
  return cursor.slice(CURSOR.length);
}

const sealCursor = async (
  cursor: string | undefined,
  request: AdminDashboardRequest,
): Promise<{ cursor?: string }> =>
  cursor === undefined ? {} : { cursor: await request.seal(CURSOR + cursor) };

const tokens = (usage: Usage): WireTokens => ({
  input: usage.inputTokens,
  cachedInput: usage.cachedInputTokens,
  cacheWrite: usage.cacheWriteTokens,
  output: usage.outputTokens,
});

const addTokens = (a: WireTokens, b: WireTokens): WireTokens => ({
  input: a.input + b.input,
  cachedInput: a.cachedInput + b.cachedInput,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  output: a.output + b.output,
});

const NO_TOKENS: WireTokens = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };

/** The cost of the tokens at `price`, or `null` without a price. */
export function cost(usage: WireTokens, price: AdminModelPrice | undefined): number | null {
  if (price === undefined) return null;
  const cached = Math.min(usage.cachedInput, usage.input);
  if (price.cacheWrite !== undefined) {
    // Clamped, so a token a provider counts as both read and written is priced once.
    const writes = Math.min(usage.cacheWrite, usage.input - cached);
    return (
      ((usage.input - cached - writes) * price.input +
        cached * (price.cachedInput ?? price.input) +
        writes * price.cacheWrite +
        usage.output * price.output) /
      1_000_000
    );
  }
  return (
    ((usage.input - cached) * price.input +
      cached * (price.cachedInput ?? price.input) +
      usage.output * price.output) /
    1_000_000
  );
}

/** Whether the provider may have charged more for the row's turns than it said. */
const missesTurns = (row: AdminDays['turns'][number]): boolean => (row.costUncoveredTurns ?? 0) > 0;

/**
 * A daily row's token cost: what the provider charged when it reported that, else its tokens at the
 * app's price (ADR-0042, decision 6). An open-weight model has no single price: it depends on which
 * upstream answered. A charge that misses a turn stays, as a lower bound (`atLeast`): the turn's
 * tokens are unknown too, so no price could fill it in.
 */
function rowCost(row: AdminDays['turns'][number], prices: AdminPrices): number | null {
  if (row.costUsd !== undefined) return row.costUsd;
  const used = tokens(row.usage);
  const priced = cost(used, priceOf(prices, row.model));
  // Only turns that broke off in their first call: no tokens to price, and maybe a charge.
  if (priced === null && missesTurns(row) && used.input + used.output === 0) return 0;
  return priced;
}

/** Marks a cost of rows whose provider's charge may miss a part. */
const atLeast = (rows: readonly AdminDays['turns'][number][]): { readonly costAtLeast?: true } =>
  rows.some(missesTurns) ? { costAtLeast: true } : {};

/** The fee of `calls` web searches: 0 for none, `null` for some without a price. */
export function webSearchCost(calls: number, prices: AdminToolPrices): number | null {
  if (calls === 0) return 0;
  const price = prices.webSearch;
  return price === undefined ? null : (calls * price.per1000Calls) / 1000;
}

const handedOff = (counts: AdminHandoffCounts): number =>
  counts.sent + counts.saved + counts.unavailable + counts.failed;

/**
 * The resolution rate of decision 5: one minus handoffs (any final state but `limited`) over new
 * conversations, kept within 0 and 1. A daily ratio, since handoffs aren't tied to conversations.
 */
export function resolution(conversations: number, handoffs: number): number | null {
  if (conversations === 0) return null;
  return Math.min(1, Math.max(0, 1 - handoffs / conversations));
}

function priceOf(prices: AdminPrices, model: string): AdminModelPrice | undefined {
  return Object.hasOwn(prices, model) ? prices[model] : undefined;
}

/** What the handlers price with: tokens by model, and hosted tools' calls. */
interface Pricing {
  readonly models: AdminPrices;
  readonly tools: AdminToolPrices;
}

function daysAnswer(days: AdminDays, from: string, to: string, pricing: Pricing): WireDays {
  const prices = pricing.models;
  const models: WireModelDay[] = days.turns.map((row) => {
    const rowTokens = tokens(row.usage);
    const searches = row.webSearchCalls ?? 0;
    return {
      day: row.day,
      bot: row.bot,
      model: row.model,
      turns: row.turns,
      failed: row.failed,
      unanswered: row.unanswered,
      tokens: rowTokens,
      cost: rowCost(row, prices),
      ...atLeast([row]),
      webSearchCalls: searches,
      webSearchCost: webSearchCost(searches, pricing.tools),
      fallbackTurns: row.fallbackTurns ?? 0,
    };
  });
  const botDays: WireBotDay[] = days.bots.map((row) => {
    const handoffs = handedOff(row.handoffs);
    return {
      day: row.day,
      bot: row.bot,
      conversations: row.conversations,
      up: row.up,
      down: row.down,
      leads: row.leads,
      handoffs,
      limited: row.handoffs.limited,
      resolution: resolution(row.conversations, handoffs),
    };
  });
  const bots = [
    ...new Set([...models.map((row) => row.bot), ...botDays.map((row) => row.bot)]),
  ].sort();
  const unpriced = [
    ...new Set(models.filter((row) => row.cost === null).map((row) => row.model)),
  ].sort();
  const sum = <T>(rows: readonly T[], of: (row: T) => number): number =>
    rows.reduce((total, row) => total + of(row), 0);
  const conversations = sum(botDays, (row) => row.conversations);
  const handoffs = sum(botDays, (row) => row.handoffs);
  const searches = sum(models, (row) => row.webSearchCalls);
  const searchCost = webSearchCost(searches, pricing.tools);
  return {
    from,
    to,
    bots,
    models,
    days: botDays,
    totals: {
      turns: sum(models, (row) => row.turns),
      failed: sum(models, (row) => row.failed),
      unanswered: sum(models, (row) => row.unanswered),
      conversations,
      up: sum(botDays, (row) => row.up),
      down: sum(botDays, (row) => row.down),
      leads: sum(botDays, (row) => row.leads),
      handoffs,
      resolution: resolution(conversations, handoffs),
      tokens: models.reduce((total, row) => addTokens(total, row.tokens), NO_TOKENS),
      cost: sum(models, (row) => row.cost ?? 0) + (searchCost ?? 0),
      ...atLeast(days.turns),
      unpriced,
      webSearch: { calls: searches, cost: searchCost },
      fallbackTurns: sum(models, (row) => row.fallbackTurns),
    },
  };
}

const share = (count: number, n: number): { rate: number | null; n: number } => ({
  rate: n === 0 ? null : Math.min(1, count / n),
  n,
});

/**
 * One bot's versions over the range (ADR-0039, decision 4), from its daily rows: per version, the
 * sums and the rates of the comparison table, each rate with its n. The earliest version to answer
 * comes first; one that answered no turn in the range (a 👍 or a lead on an older answer) last.
 */
function versionsAnswer(
  days: AdminDays,
  query: { from: string; to: string; bot: string },
  pricing: Pricing,
): WireVersions {
  interface Sums {
    conversations: number;
    turns: number;
    failed: number;
    unanswered: number;
    cost: number | null;
    webSearchCalls: number;
    up: number;
    down: number;
    handoffs: number;
    leads: number;
    firstDay: string | null;
  }
  const byVersion = new Map<string, Sums>();
  const of = (row: { readonly version?: string | undefined }): Sums => {
    const name = row.version ?? 'default';
    let sums = byVersion.get(name);
    if (sums === undefined) {
      sums = {
        conversations: 0,
        turns: 0,
        failed: 0,
        unanswered: 0,
        cost: 0,
        webSearchCalls: 0,
        up: 0,
        down: 0,
        handoffs: 0,
        leads: 0,
        firstDay: null,
      };
      byVersion.set(name, sums);
    }
    return sums;
  };
  for (const row of days.turns) {
    const sums = of(row);
    const spent = rowCost(row, pricing.models);
    sums.webSearchCalls += row.webSearchCalls ?? 0;
    sums.turns += row.turns;
    sums.failed += row.failed;
    sums.unanswered += row.unanswered;
    sums.cost = sums.cost === null || spent === null ? null : sums.cost + spent;
    if (row.turns > 0 && (sums.firstDay === null || row.day < sums.firstDay)) {
      sums.firstDay = row.day;
    }
  }
  for (const row of days.bots) {
    const sums = of(row);
    sums.conversations += row.conversations;
    sums.up += row.up;
    sums.down += row.down;
    sums.handoffs += handedOff(row.handoffs);
    sums.leads += row.leads;
  }
  const versions = [...byVersion].map(([version, sums]): WireVersion => {
    const searchCost = webSearchCost(sums.webSearchCalls, pricing.tools);
    // Tokens and, when priced, web search; unpriced searches show in their own column.
    const total = sums.cost === null ? null : sums.cost + (searchCost ?? 0);
    return {
      version,
      conversations: sums.conversations,
      turns: sums.turns,
      failed: sums.failed,
      // No turn, nothing priced: not a cost of zero.
      cost: sums.turns === 0 ? null : total,
      ...atLeast(days.turns.filter((row) => (row.version ?? 'default') === version)),
      costPerConversation:
        total === null || sums.conversations === 0 ? null : total / sums.conversations,
      webSearch: { calls: sums.webSearchCalls, cost: searchCost },
      up: sums.up,
      down: sums.down,
      downShare: share(sums.down, sums.up + sums.down),
      unanswered: share(sums.unanswered, sums.turns),
      handoffs: share(sums.handoffs, sums.conversations),
      leads: sums.leads,
      leadsPer100: sums.conversations === 0 ? null : (sums.leads / sums.conversations) * 100,
      firstDay: sums.firstDay,
    };
  });
  // Code-unit order, as the stores sort: a locale's collation could differ by host.
  const firstOf = (row: WireVersion): string => row.firstDay ?? '\uffff';
  versions.sort((a, b) =>
    firstOf(a) === firstOf(b) ? (a.version < b.version ? -1 : 1) : firstOf(a) < firstOf(b) ? -1 : 1,
  );
  return { from: query.from, to: query.to, bot: query.bot, versions };
}

/**
 * The least role of each handler (ADR-0034, decision 2): daily totals hold no conversation or
 * visitor, so a `viewer` may read them; lists, ratings' comments and transcripts need `reviewer`.
 * Core checks these, and gives every handler the admin store's reads limited to the user's bots,
 * so the handlers don't filter by bot themselves.
 */
export const HANDLER_ROLES: Readonly<Record<string, AdminRole>> = Object.freeze({
  days: 'viewer',
  versions: 'viewer',
  conversations: 'reviewer',
  ratings: 'reviewer',
  transcript: 'reviewer',
});

/**
 * The read handlers by action name. `prices` and `toolPrices` stay on the server; the browser gets
 * costs, never the price table.
 */
export function createHandlers(
  prices: AdminPrices,
  toolPrices: AdminToolPrices = {},
): Readonly<Record<string, AdminDashboardHandler>> {
  const pricing: Pricing = { models: prices, tools: toolPrices };
  return {
    /** Daily rows of the range, priced, with resolution rates. */
    days: async (request) => {
      const query = range(object(request.input));
      const days = await request.store.days(query, request.signal);
      return daysAnswer(days, query.from, query.to, pricing);
    },

    /**
     * One bot's prompt versions side by side, for the range (ADR-0039, decision 4). It compares
     * every version, so it takes no version filter.
     */
    versions: async (request) => {
      const { from, to, bot } = range(object(request.input));
      if (bot === undefined) throw invalid('bot is required.');
      const days = await request.store.days({ from, to, bot, source: 'chat' }, request.signal);
      return versionsAnswer(days, { from, to, bot }, pricing);
    },

    /**
     * The conversations started in the range, most expensive (`tokens`) or latest first. The store
     * doesn't say which model a conversation used, so its cost is given only when its bot answered
     * with a single priced model in the range.
     */
    conversations: async (request): Promise<WirePage<WireConversation>> => {
      const input = object(request.input);
      const query = range(input);
      const order = oneOf(input, 'order', ['tokens', 'latest'] as const) ?? 'tokens';
      const rated = oneOf(input, 'rated', ['down'] as const);
      const cursor = await openCursor(input, request);
      const [page, days] = await Promise.all([
        request.store.conversations(
          {
            ...query,
            order,
            limit: limit(input),
            ...(rated === undefined ? {} : { rated }),
            ...(cursor === undefined ? {} : { cursor }),
          },
          request.signal,
        ),
        request.store.days(query, request.signal),
      ]);
      const modelsOf = new Map<string, Set<string>>();
      for (const row of days.turns) {
        const set = modelsOf.get(row.bot) ?? new Set<string>();
        set.add(row.model);
        modelsOf.set(row.bot, set);
      }
      const priceFor = (bot: string): AdminModelPrice | undefined => {
        const models = modelsOf.get(bot);
        if (models?.size !== 1) return undefined;
        const [model] = models;
        return model === undefined ? undefined : priceOf(prices, model);
      };
      const items = await Promise.all(
        page.items.map(async (item): Promise<WireConversation> => {
          const itemTokens = tokens(item.usage);
          return {
            ref: await request.seal(item.conversationId),
            bot: item.bot,
            firstAt: item.firstAt,
            lastAt: item.lastAt,
            turns: item.turns,
            tokens: itemTokens,
            cost: cost(itemTokens, priceFor(item.bot)),
            up: item.up,
            down: item.down,
            transcript: item.transcript,
          };
        }),
      );
      return { items, ...(await sealCursor(page.cursor, request)) };
    },

    /** The ratings given in the range, newest first, with the visitor's comments. */
    ratings: async (request): Promise<WirePage<WireRating>> => {
      const input = object(request.input);
      const query = range(input);
      const rating = oneOf(input, 'rating', ['up', 'down'] as const);
      const cursor = await openCursor(input, request);
      const page = await request.store.ratings(
        {
          ...query,
          limit: limit(input),
          ...(rating === undefined ? {} : { rating }),
          ...(cursor === undefined ? {} : { cursor }),
        },
        request.signal,
      );
      const items = await Promise.all(
        page.items.map(
          async (item): Promise<WireRating> => ({
            ref: await request.seal(item.conversationId),
            bot: item.bot,
            at: item.at,
            rating: item.rating,
            ...(item.comment === undefined ? {} : { comment: item.comment }),
          }),
        ),
      );
      return { items, ...(await sealCursor(page.cursor, request)) };
    },

    /** A conversation's stored transcript, by its sealed reference; empty without one. */
    transcript: async (request): Promise<WireTranscript> => {
      const ref = text(object(request.input), 'ref', MAX_REF);
      if (ref === undefined) throw invalid('ref is required.');
      const conversationId = await request.open(ref);
      if (conversationId === undefined || conversationId.startsWith(CURSOR)) {
        throw new DashboardError('not_found', 'Unknown conversation.');
      }
      const records = await request.store.transcript(conversationId, request.signal);
      const modelOf = await transcriptModels(request, records);
      return {
        turns: records.map((record) => ({
          at: record.at,
          input: record.input,
          attachments: record.attachments,
          answer: record.answer ?? null,
          ai: Boolean(record.answer),
          ...modelOf(record),
          citations: record.citations.map((citation) => ({
            index: citation.index,
            title: citation.title,
            ...(citation.url === undefined ? {} : { url: citation.url }),
          })),
          ...(record.check === undefined ? {} : { check: record.check }),
          reason: record.reason,
        })),
      };
    },
  };
}
