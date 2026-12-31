import { AskdareError } from '../errors';
import type { ChatTokenUsage } from '../server/usage-report';
import { checkLimit, checkRange, dayOf, parseDay, versionOf } from './bounds';
import { memoryLiveChats } from './memory-live-chats';
import { memoryLiveSettings } from './memory-live-settings';
import type {
  AdminBotDayRow,
  AdminConversationSummary,
  AdminDayRow,
  AdminHandoffState,
  AdminPage,
  AdminRecordKey,
  AdminSource,
  AdminStore,
  AdminStoredRating,
  AdminTranscriptRecord,
  AdminTurnRecord,
} from './port';

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };

interface TurnRow extends Mutable<AdminDayRow> {
  readonly version: string;
  readonly source: AdminSource;
  webSearchCalls: number;
  fallbackTurns: number;
  /** Turns whose whole cost is in `costUsd`: it was reported in full, or there was none. */
  covered: number;
  /** Turns with `costPartial`, which count as uncovered in a row without a cost too. */
  partial: number;
}
interface BotRow extends Mutable<AdminBotDayRow> {
  readonly version: string;
  readonly source: AdminSource;
}

const zeroUsage = (): Mutable<ChatTokenUsage> => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
});
const addUsage = (into: Mutable<ChatTokenUsage>, usage: ChatTokenUsage): void => {
  into.inputTokens += usage.inputTokens;
  into.cachedInputTokens += usage.cachedInputTokens;
  into.cacheWriteTokens += usage.cacheWriteTokens;
  into.outputTokens += usage.outputTokens;
  into.reasoningTokens += usage.reasoningTokens;
};
/** The highest charge a turn is taken to have, in US dollars: more is a broken report. */
const MAX_COST = 1_000_000;
/** A turn's reported charge, or undefined for none; anything but an amount counts as none. */
const costOf = ({ costUsd }: AdminTurnRecord): number | undefined =>
  typeof costUsd === 'number' && costUsd >= 0 && costUsd <= MAX_COST ? costUsd : undefined;
const tokens = (usage: ChatTokenUsage): number => usage.inputTokens + usage.outputTokens;

const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'cacheWriteTokens',
  'outputTokens',
  'reasoningTokens',
] as const;
type UsageSplit = NonNullable<AdminTurnRecord['usageByModel']>;

/**
 * The turn's usage per model, when it is a split a store may use: 2 to 8 parts, each with a model
 * name of 1 to 200 characters and whole counts, that sum to `usage` field by field. Otherwise
 * undefined, and all of `usage` counts under `model`.
 */
function splitOf({ usage, usageByModel }: AdminTurnRecord): UsageSplit | undefined {
  if (!Array.isArray(usageByModel) || usageByModel.length < 2 || usageByModel.length > 8) {
    return undefined;
  }
  const parts: UsageSplit = usageByModel;
  const named = parts.every(
    (part) =>
      typeof part?.model === 'string' &&
      part.model.length >= 1 &&
      part.model.length <= 200 &&
      USAGE_FIELDS.every((field) => {
        const value: unknown = part.usage?.[field];
        return Number.isSafeInteger(value) && Number(value) >= 0;
      }),
  );
  // Before the sums: a part that isn't one has no counts to read.
  if (!named) return undefined;
  const sums = USAGE_FIELDS.every(
    (field) => parts.reduce((sum, part) => sum + part.usage[field], 0) === usage[field],
  );
  return sums ? parts : undefined;
}

/** Whether a part has anything to add: one without tokens gets no row. */
const hasTokens = (usage: ChatTokenUsage): boolean =>
  USAGE_FIELDS.some((field) => usage[field] > 0);

/** `model`'s part of a split: zeros when no part names it. */
const partOf = (split: UsageSplit, model: string): ChatTokenUsage => {
  const total = zeroUsage();
  for (const part of split) if (part.model === model) addUsage(total, part.usage);
  return total;
};

const key = (...parts: readonly (string | number)[]): string => parts.join('\u0000');
// Copies in and out, so nobody changes a stored record behind the store's back.
const copy = <T>(value: T): T => structuredClone(value);
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const CURSOR = /^m:(\d+)$/;
/** A page of `items` from the offset in `cursor`. */
function page<T>(items: readonly T[], limit: number, cursor: string | undefined): AdminPage<T> {
  let offset = 0;
  if (cursor !== undefined) {
    const match = CURSOR.exec(cursor);
    if (!match) throw new AskdareError('invalid_input', { message: 'Unknown cursor.' });
    offset = Number(match[1]);
  }
  const end = offset + checkLimit(limit);
  const slice = copy(items.slice(offset, end));
  return end < items.length ? { items: slice, cursor: `m:${end}` } : { items: slice };
}

/**
 * Admin records in this process's memory, for tests and local development. Every instance has its
 * own, and a restart forgets them, so production warns.
 */
export function memoryAdminStore(): AdminStore {
  if (process.env['NODE_ENV'] === 'production') {
    console.warn(
      '[askdare] Admin records are kept in memory, per instance, and lost on restart. Use a shared store such as @boldare/askdare-postgres.',
    );
  }
  const turns = new Map<string, AdminTurnRecord>();
  const ratings = new Map<string, AdminStoredRating>();
  const transcripts = new Map<string, AdminTranscriptRecord>();
  const turnRows = new Map<string, TurnRow>();
  const botRows = new Map<string, BotRow>();
  const live = memoryLiveChats();

  const turnRow = (record: AdminTurnRecord, model: string = record.model): TurnRow => {
    const day = dayOf(record.at);
    const version = versionOf(record);
    const id = key(day, record.bot, version, model, record.source);
    let row = turnRows.get(id);
    if (!row) {
      row = {
        day,
        bot: record.bot,
        version,
        model,
        source: record.source,
        turns: 0,
        failed: 0,
        unanswered: 0,
        usage: zeroUsage(),
        webSearchCalls: 0,
        fallbackTurns: 0,
        covered: 0,
        partial: 0,
      };
      turnRows.set(id, row);
    }
    return row;
  };
  const botRow = (bot: string, version: string, at: number, source: AdminSource): BotRow => {
    const day = dayOf(at);
    const id = key(day, bot, version, source);
    let row = botRows.get(id);
    if (!row) {
      row = {
        day,
        bot,
        version,
        source,
        conversations: 0,
        up: 0,
        down: 0,
        leads: 0,
        handoffs: { sent: 0, saved: 0, unavailable: 0, failed: 0, limited: 0 },
      };
      botRows.set(id, row);
    }
    return row;
  };
  const rate = (rating: AdminStoredRating, delta: 1 | -1): void => {
    botRow(rating.bot, versionOf(rating), rating.at, rating.source)[rating.rating] += delta;
  };
  /** Every record of every conversation, for the lists. Memory may scan; other stores may not. */
  const records = (): (AdminTurnRecord | AdminStoredRating | AdminTranscriptRecord)[] => [
    ...turns.values(),
    ...ratings.values(),
    ...transcripts.values(),
  ];

  const store: AdminStore = {
    name: 'memory',
    liveChats: live.liveChats,
    liveSettings: memoryLiveSettings(),

    async diagnose() {
      return process.env['NODE_ENV'] === 'development'
        ? []
        : [
            {
              status: 'warn',
              title: 'Admin records are kept in memory: a deploy or restart forgets them.',
              fix: 'Use postgresAdminStore() from @boldare/askdare-postgres, or upstashAdminStore() from @boldare/askdare-upstash.',
            },
          ];
    },

    async recordTurn(record, options) {
      options?.signal?.throwIfAborted();
      const id = key(record.conversationId, record.at);
      if (turns.has(id)) return;
      turns.set(id, copy(record));
      const row = turnRow(record);
      row.turns += 1;
      if (record.outcome === 'failed') row.failed += 1;
      if (record.unanswered) row.unanswered += 1;
      const split = splitOf(record);
      addUsage(row.usage, split ? partOf(split, record.model) : record.usage);
      for (const part of split ?? []) {
        if (part.model === record.model || !hasTokens(part.usage)) continue;
        addUsage(turnRow(record, part.model).usage, part.usage);
      }
      row.webSearchCalls += record.webSearchCalls ?? 0;
      if (record.fallback === true) row.fallbackTurns += 1;
      const costUsd = costOf(record);
      if (costUsd !== undefined) row.costUsd = (row.costUsd ?? 0) + costUsd;
      if (record.costPartial) row.partial += 1;
      else if (costUsd !== undefined || tokens(record.usage) === 0) row.covered += 1;
      if (record.newConversation) {
        botRow(record.bot, versionOf(record), record.at, record.source).conversations += 1;
      }
    },

    async recordRating(record, options) {
      options?.signal?.throwIfAborted();
      const id = key(record.conversationId, record.itemId);
      const stored = ratings.get(id);
      if (stored) {
        rate(stored, -1);
        ratings.delete(id);
      }
      if (record.rating === null) return;
      const rating = copy(record) as AdminStoredRating;
      ratings.set(id, rating);
      rate(rating, 1);
    },

    async recordTranscript(record, options) {
      options?.signal?.throwIfAborted();
      transcripts.set(key(record.conversationId, record.at, record.itemId ?? ''), copy(record));
    },

    async count(event, signal) {
      signal?.throwIfAborted();
      const row = botRow(event.bot, versionOf(event), event.at, event.source);
      if (event.kind === 'lead') row.leads += 1;
      else row.handoffs[event.state satisfies AdminHandoffState] += 1;
    },

    async days(range, signal) {
      signal?.throwIfAborted();
      const { from, to, source, version } = checkRange(range);
      const wanted = (row: TurnRow | BotRow): boolean =>
        row.day >= from &&
        row.day <= to &&
        source(row.source) &&
        version(row) &&
        (range.bot === undefined || row.bot === range.bot);

      const turnTotals = new Map<string, Omit<TurnRow, 'source'>>();
      for (const row of turnRows.values()) {
        if (!wanted(row)) continue;
        const id = key(row.day, row.bot, row.version, row.model);
        let total = turnTotals.get(id);
        if (!total) {
          total = {
            day: row.day,
            bot: row.bot,
            version: row.version,
            model: row.model,
            turns: 0,
            failed: 0,
            unanswered: 0,
            usage: zeroUsage(),
            webSearchCalls: 0,
            fallbackTurns: 0,
            covered: 0,
            partial: 0,
          };
          turnTotals.set(id, total);
        }
        total.turns += row.turns;
        total.failed += row.failed;
        total.unanswered += row.unanswered;
        addUsage(total.usage, row.usage);
        total.webSearchCalls += row.webSearchCalls;
        total.fallbackTurns += row.fallbackTurns;
        if (row.costUsd !== undefined) total.costUsd = (total.costUsd ?? 0) + row.costUsd;
        total.covered += row.covered;
        total.partial += row.partial;
      }
      const botTotals = new Map<string, Mutable<AdminBotDayRow>>();
      for (const row of botRows.values()) {
        if (!wanted(row)) continue;
        const id = key(row.day, row.bot, row.version);
        let total = botTotals.get(id);
        if (!total) {
          total = {
            day: row.day,
            bot: row.bot,
            version: row.version,
            conversations: 0,
            up: 0,
            down: 0,
            leads: 0,
            handoffs: { sent: 0, saved: 0, unavailable: 0, failed: 0, limited: 0 },
          };
          botTotals.set(id, total);
        }
        total.conversations += row.conversations;
        total.up += row.up;
        total.down += row.down;
        total.leads += row.leads;
        for (const state of Object.keys(total.handoffs) as AdminHandoffState[]) {
          total.handoffs[state] += row.handoffs[state];
        }
      }
      return {
        turns: [...turnTotals.values()]
          .map(({ covered, partial, ...row }) => {
            const missed = row.costUsd === undefined ? partial : row.turns - covered;
            return missed > 0 ? { ...row, costUncoveredTurns: missed } : row;
          })
          .sort(
            (a, b) =>
              by(a.day, b.day) ||
              by(a.bot, b.bot) ||
              by(versionOf(a), versionOf(b)) ||
              by(a.model, b.model),
          ),
        bots: [...botTotals.values()].sort(
          (a, b) => by(a.day, b.day) || by(a.bot, b.bot) || by(versionOf(a), versionOf(b)),
        ),
      };
    },

    async conversations(query, signal) {
      signal?.throwIfAborted();
      const { from, to, source, version } = checkRange(query);
      checkLimit(query.limit);
      const summaries = new Map<
        string,
        Mutable<AdminConversationSummary> & { source: AdminSource; versioned: boolean }
      >();
      const sorted = records().sort((a, b) => a.at - b.at);
      for (const record of sorted) {
        let summary = summaries.get(record.conversationId);
        if (!summary) {
          summary = {
            conversationId: record.conversationId,
            bot: record.bot,
            version: versionOf(record),
            versioned: false,
            visitor: record.visitor,
            source: record.source,
            firstAt: record.at,
            lastAt: record.at,
            turns: 0,
            usage: zeroUsage(),
            up: 0,
            down: 0,
            transcript: false,
          };
          summaries.set(record.conversationId, summary);
        }
        summary.lastAt = record.at;
        if ('usage' in record) {
          // The version of the first turn, which a rating or transcript before it can't change.
          if (!summary.versioned) {
            summary.version = versionOf(record);
            summary.versioned = true;
          }
          summary.turns += 1;
          addUsage(summary.usage, record.usage);
        } else if ('input' in record) {
          summary.transcript = true;
        } else {
          summary[record.rating] += 1;
        }
      }
      const items = [...summaries.values()]
        .filter((summary) => {
          const day = dayOf(summary.firstAt);
          return (
            day >= from &&
            day <= to &&
            source(summary.source) &&
            version(summary) &&
            (query.bot === undefined || summary.bot === query.bot) &&
            (query.rated !== 'down' || summary.down > 0)
          );
        })
        .sort(
          (a, b) =>
            (query.order === 'tokens' ? tokens(b.usage) - tokens(a.usage) : 0) ||
            b.lastAt - a.lastAt ||
            by(a.conversationId, b.conversationId),
        )
        .map(({ source: _source, versioned: _versioned, ...summary }) => summary);
      return page(items, query.limit, query.cursor);
    },

    async ratings(query, signal) {
      signal?.throwIfAborted();
      const { from, to, source, version } = checkRange(query);
      checkLimit(query.limit);
      const items = [...ratings.values()]
        .filter((rating) => {
          const day = dayOf(rating.at);
          return (
            day >= from &&
            day <= to &&
            source(rating.source) &&
            version(rating) &&
            (query.bot === undefined || rating.bot === query.bot) &&
            (query.rating === undefined || rating.rating === query.rating)
          );
        })
        .sort(
          (a, b) => b.at - a.at || by(a.conversationId, b.conversationId) || by(a.itemId, b.itemId),
        );
      return page(items, query.limit, query.cursor);
    },

    async transcript(conversationId, signal) {
      signal?.throwIfAborted();
      return copy(
        [...transcripts.values()]
          .filter((record) => record.conversationId === conversationId)
          .sort((a, b) => a.at - b.at),
      );
    },

    async deleteConversation(conversationId, signal) {
      signal?.throwIfAborted();
      await live.forget(conversationId, signal);
      const maps = [turns, ratings, transcripts] as Map<string, AdminRecordKey>[];
      for (const map of maps) {
        for (const [id, record] of map) {
          if (record.conversationId === conversationId) map.delete(id);
        }
      }
    },

    async sweep({ recordsBefore, daysBefore, limit }, signal) {
      signal?.throwIfAborted();
      parseDay(daysBefore);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new AskdareError('invalid_input', { message: 'A limit must be a positive integer.' });
      }
      let deleted = live.sweep(recordsBefore, limit, signal);
      const maps = [turns, ratings, transcripts] as Map<string, { readonly at: number }>[];
      for (const map of maps) {
        for (const [id, record] of map) {
          if (deleted >= limit) return deleted;
          signal?.throwIfAborted();
          if (record.at >= recordsBefore) continue;
          map.delete(id);
          deleted += 1;
        }
      }
      for (const map of [turnRows, botRows] as Map<string, { readonly day: string }>[]) {
        for (const [id, row] of map) {
          if (deleted >= limit) return deleted;
          signal?.throwIfAborted();
          if (row.day >= daysBefore) continue;
          map.delete(id);
          deleted += 1;
        }
      }
      return deleted;
    },
  };
  return store;
}
