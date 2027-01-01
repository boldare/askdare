import { createHash, randomUUID } from 'node:crypto';
import type {
  AdminBotDayRow,
  AdminConversationSummary,
  AdminDayRow,
  AdminDays,
  AdminHandoffState,
  AdminLiveChat,
  AdminLiveChats,
  AdminLiveSettings,
  AdminLiveSettingsRecord,
  AdminPage,
  AdminRange,
  AdminRecordKey,
  AdminSource,
  AdminStore,
  AdminStoredRating,
  AdminTranscriptRecord,
  AdminTurnRecord,
  AdminWriteOptions,
  ConversationStoreCheck,
} from '@boldare/askdare';
import { lazyClient } from '../client';
import type { RedisEval } from '../index';
import {
  COUNT_SCRIPT,
  DAYS_SCRIPT,
  DELETE_SCRIPT,
  LIST_SCRIPT,
  LIVE_ATTEND_SCRIPT,
  LIVE_DESK_SCRIPT,
  LIVE_LIST_SCRIPT,
  LIVE_PUT_SCRIPT,
  LIVE_REMOVE_SCRIPT,
  LIVE_SETTINGS_GET_SCRIPT,
  LIVE_SETTINGS_PUT_SCRIPT,
  OLDEST_SCRIPT,
  RATING_SCRIPT,
  SWEEP_SCRIPT,
  TRANSCRIPT_READ_SCRIPT,
  TRANSCRIPT_SCRIPT,
  TURN_SCRIPT,
} from './scripts';

export interface UpstashAdminStoreOptions {
  /** An existing client. Otherwise one is created from `url` and `token`. */
  readonly redis?: RedisEval;
  /** Default `process.env.UPSTASH_REDIS_REST_URL` (Upstash console), else `KV_REST_API_URL` (Vercel Marketplace). */
  readonly url?: string;
  /** Default `process.env.UPSTASH_REDIS_REST_TOKEN`, else `KV_REST_API_TOKEN`. */
  readonly token?: string;
  /** Key prefix, to share one database between apps. Default `askdare:`; keys go under `<prefix>admin:`. */
  readonly prefix?: string;
}

const DAY_MS = 86_400_000;
/** Daily rows hold no personal data and are kept this long (ADR-0032). */
const DAY_ROW_DAYS = 400;
/** A record's time to live when a write passes no retention: the longest core allows. */
const LONGEST_RETENTION_DAYS = 400;
const MAX_RANGE_DAYS = 400;
const MAX_PAGE = 100;
const SOURCES: readonly AdminSource[] = ['chat', 'console'];
const HANDOFF_STATES: readonly AdminHandoffState[] = [
  'sent',
  'saved',
  'unavailable',
  'failed',
  'limited',
];
/** Separates the parts of stored values and daily-row fields; JSON never contains it raw. */
const SEP = '\u001f';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR = /^u1\.([A-Za-z0-9_-]+)$/;

type ChatTokenUsage = AdminTurnRecord['usage'];
type Mutable<T> = { -readonly [K in keyof T]: T[K] extends object ? Mutable<T[K]> : T[K] };

const invalid = (message: string): RangeError => new RangeError(`[askdare-upstash] ${message}`);

/** The day number (days since 1970-01-01, UTC) of a `YYYY-MM-DD` day; throws for a malformed one. */
function parseDay(day: string): number {
  const at = DAY.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day) {
    throw invalid('A day must be YYYY-MM-DD.');
  }
  return at / DAY_MS;
}
const dayString = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
const dayNumber = (at: number): number => Math.floor(at / DAY_MS);

/** The range's day numbers and sources, or throws for one outside the bounds. */
function checkRange(range: AdminRange): { days: number[]; sources: readonly AdminSource[] } {
  const from = parseDay(range.from);
  const to = parseDay(range.to);
  if (to < from) throw invalid('A range must end on or after its start.');
  if (to - from + 1 > MAX_RANGE_DAYS)
    throw invalid(`A range covers at most ${MAX_RANGE_DAYS} days.`);
  // Version names are per bot (ADR-0039).
  if (range.version !== undefined && range.bot === undefined) {
    throw invalid('A version filter needs a bot.');
  }
  const days: number[] = [];
  for (let n = from; n <= to; n += 1) days.push(n);
  const source = range.source ?? 'chat';
  return { days, sources: source === 'all' ? SOURCES : [source] };
}

function checkLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
    throw invalid(`A limit must be 1 to ${MAX_PAGE}.`);
  }
  return limit;
}

function checkAt(at: number): string {
  if (!Number.isSafeInteger(at) || at < 0)
    throw invalid('A record time must be epoch milliseconds.');
  return String(at);
}

/** Key names hold this hash, never the conversation ID. */
const hashOf = (conversationId: string): string =>
  createHash('sha1').update(conversationId).digest('hex');
/** A removed chat's mark: the SHA-1 of the ID and the target, never either in clear. */
const chatMarkOf = (conversationId: string, target: string): string =>
  createHash('sha1')
    .update(JSON.stringify([conversationId, target]))
    .digest('hex');

const LIVE_STATES: ReadonlySet<string> = new Set(['waiting', 'live', 'missed']);
/** The latest time a script turns back into text exactly: Lua prints a larger one as a float. */
const MAX_SCRIPT_TIME = 9_999_999_999_999;

function checkLiveChat(chat: AdminLiveChat): void {
  if (!LIVE_STATES.has(chat.state))
    throw invalid('A live chat state must be waiting, live or missed.');
  checkAt(chat.openedAt);
  checkAt(chat.activityAt);
  for (const value of [chat.bot, chat.conversationId, chat.target]) {
    if (typeof value !== 'string' || value === '') {
      throw invalid('A live chat needs a bot, a conversation ID and a target.');
    }
  }
}

/** The most bots one read of live chat settings may ask for. */
const MAX_SETTINGS_BOTS = 100;

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

function checkLiveSettingsPut(bot: string, value: unknown, expectedVersion: number): void {
  if (typeof bot !== 'string' || bot === '') throw invalid('Live chat settings need a bot.');
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw invalid('An expected version must be a whole number from 0.');
  }
  if (!isPlain(value)) throw invalid('Live chat settings must be an object of fields.');
  for (const entry of Object.values(value)) {
    const at = isPlain(entry) ? entry['at'] : undefined;
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) {
      throw invalid('Each live chat setting needs a time in whole epoch milliseconds.');
    }
  }
}

/** A bot's live chat settings as `LIVE_SETTINGS_PUT_SCRIPT` stores them (see scripts.ts). */
function liveSettingsOf(bot: string, value: string): AdminLiveSettingsRecord {
  const at = value.indexOf(SEP);
  if (at < 1) throw new Error('[askdare-upstash] Unexpected live chat settings in Redis.');
  return {
    bot,
    version: Number(value.slice(0, at)),
    fields: JSON.parse(value.slice(at + 1)) as AdminLiveSettingsRecord['fields'],
  };
}

/** A live chat as `LIVE_PUT_SCRIPT` stores it (see scripts.ts). */
function liveChatOf(value: string): AdminLiveChat {
  const [state = '', openedAt, activityAt, bk = '', target = '', by = '', id = ''] =
    value.split(SEP);
  return {
    bot: decodeURIComponent(bk),
    conversationId: decodeURIComponent(id),
    target: decodeURIComponent(target),
    // Written by this store from a checked chat.
    state: state as AdminLiveChat['state'],
    openedAt: Number(openedAt),
    activityAt: Number(activityAt),
    ...(by === '' ? {} : { by: decodeURIComponent(by.slice(1)) }),
  };
}
const botKey = (bot: string): string => encodeURIComponent(bot);
/**
 * A record's prompt version (ADR-0039). Core always sets it; one without, as a caller written
 * against 0.7 would pass, is `default`, as everything written before 0.8 reads.
 */
const versionOf = (record: { readonly version?: string | undefined }): string =>
  record.version ?? 'default';
/** A prompt version in a key name or a stored value: URI-encoded, like the bot. */
const versionKey = (version: string): string => encodeURIComponent(version);
/** A daily-row field's JSON key. The version is last: fields from before 0.8 have none. */
const turnRow = (source: AdminSource, bot: string, model: string, version: string): string =>
  JSON.stringify(['t', source, bot, model, version]);
const botRow = (source: AdminSource, bot: string, version: string): string =>
  JSON.stringify(['b', source, bot, version]);
/** The index keys' suffix for a query's bot and version. */
const indexSuffix = (range: AdminRange): string =>
  range.bot === undefined
    ? ''
    : `:${botKey(range.bot)}${range.version === undefined ? '' : `:${versionKey(range.version)}`}`;
/** When a day's rows expire. */
const dayExpiry = (day: number): string => String((day + 1 + DAY_ROW_DAYS) * DAY_MS);

/** A string from a script's reply: scripts prefix strings with `~` (see scripts.ts). */
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('~')) {
    throw new Error('[askdare-upstash] Unexpected reply from Redis.');
  }
  return value.slice(1);
}
const num = (value: unknown): number => Number(value ?? 0);

const encodeCursor = (score: string, member: string): string =>
  `u1.${Buffer.from(JSON.stringify([score, member])).toString('base64url')}`;
function decodeCursor(cursor: string | undefined): [string, string] {
  if (cursor === undefined) return ['', ''];
  const match = CURSOR.exec(cursor);
  try {
    const value: unknown = match
      ? JSON.parse(Buffer.from(match[1] ?? '', 'base64url').toString())
      : 0;
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      /^-?\d+$/.test(value[0]) &&
      typeof value[1] === 'string' &&
      value[1] !== ''
    ) {
      return [value[0], value[1]];
    }
  } catch {
    // Refused below.
  }
  throw invalid('Unknown cursor.');
}

const zeroUsage = (): Mutable<ChatTokenUsage> => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
});
const usageOf = (values: Record<string, number>): ChatTokenUsage => ({
  inputTokens: values['i'] ?? 0,
  cachedInputTokens: values['ci'] ?? 0,
  cacheWriteTokens: values['cw'] ?? 0,
  outputTokens: values['o'] ?? 0,
  reasoningTokens: values['r'] ?? 0,
});
/**
 * A count as Redis can add it, or 0. The script writes the turn before its counters, so one that
 * `HINCRBY` refuses would leave a turn that is counted nowhere and never expires.
 */
const whole = (value: number): number => {
  const count = Math.round(value);
  return Number.isSafeInteger(count) ? count : 0;
};
/** Counters are whole numbers, so charges are kept in billionths of a US dollar. */
const NANO = 1_000_000_000;
/** The highest charge a turn is taken to have, in US dollars: more is a broken report. */
const MAX_COST = 1_000_000;
/** A turn's reported charge, or undefined for none; anything but an amount counts as none. */
const costOf = ({ costUsd }: AdminTurnRecord): number | undefined =>
  typeof costUsd === 'number' && costUsd >= 0 && costUsd <= MAX_COST ? costUsd : undefined;
const by = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Usage = AdminTurnRecord['usage'];
type UsageSplit = NonNullable<AdminTurnRecord['usageByModel']>;

const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'cacheWriteTokens',
  'outputTokens',
  'reasoningTokens',
] as const;

/** A usage as a daily row's fields. */
const usageCounters = (usage: Usage): [string, number][] => [
  ['i', usage.inputTokens],
  ['ci', usage.cachedInputTokens],
  ['cw', usage.cacheWriteTokens],
  ['o', usage.outputTokens],
  ['r', usage.reasoningTokens],
];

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

/** `model`'s part of a split: zeros when no part names it. */
function partOf(split: UsageSplit, model: string): Usage {
  const sum = (field: (typeof USAGE_FIELDS)[number]): number =>
    split.reduce((total, part) => total + (part.model === model ? part.usage[field] : 0), 0);
  return {
    inputTokens: sum('inputTokens'),
    cachedInputTokens: sum('cachedInputTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    outputTokens: sum('outputTokens'),
    reasoningTokens: sum('reasoningTokens'),
  };
}

/**
 * Admin records in Upstash Redis (ADR-0032), for sites with no SQL database. Every query is answered
 * from aggregates, sorted sets and summaries kept at write time, each write and read is one atomic
 * script, and no key name holds a conversation ID, a visitor or content.
 *
 * ```ts
 * createChatHandler({ bots, admin: { store: upstashAdminStore(), retentionDays: 30 } });
 * ```
 *
 * Retention: `sweep()` (core's, on a schedule) deletes records older than `admin.retentionDays`,
 * live chats without activity since then, and daily rows older than 400 days. As a backstop, a
 * conversation's keys also expire `admin.retentionDays` after its latest record (core passes it
 * with every write), the list of live chats no earlier than that after its latest activity, and
 * daily rows 400 days after their day.
 */
export function upstashAdminStore(options: UpstashAdminStoreOptions = {}): AdminStore {
  const prefix = `${options.prefix ?? 'askdare:'}admin:`;
  const client = lazyClient(options);

  /**
   * Runs a script. `ttlMs` is the records' time to live for a write; 0 for the other scripts, which
   * then keep the one the conversation's latest write set (see scripts.ts).
   */
  const run = async <T>(
    script: string,
    args: readonly (string | number)[],
    signal: AbortSignal | undefined,
    ttlMs = 0,
  ): Promise<T> => {
    signal?.throwIfAborted();
    return client().eval<(string | number)[], T>(script, [], [prefix, Date.now(), ttlMs, ...args]);
  };
  /** The time to live of a write's records: `admin.retentionDays`, as core passes it. */
  const ttlOf = (options: AdminWriteOptions | undefined): number => {
    const days = options?.retentionDays ?? LONGEST_RETENTION_DAYS;
    if (!Number.isFinite(days) || days <= 0) throw invalid('retentionDays must be positive.');
    return Math.ceil(days * DAY_MS);
  };
  const owner = (record: AdminRecordKey & { readonly version?: string | undefined }): string[] => [
    hashOf(record.conversationId),
    record.conversationId,
    record.bot,
    botKey(record.bot),
    record.visitor,
    record.source,
    versionKey(versionOf(record)),
  ];

  /** A page from the union of index keys; `[items, cursor]`. */
  const list = async (
    mode: 'c' | 'r',
    keys: readonly string[],
    downs: readonly string[],
    limit: number,
    cursor: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<{ items: unknown[]; cursor?: string }> => {
    const [score, member] = decodeCursor(cursor);
    const reply = await run<unknown[]>(
      LIST_SCRIPT,
      [
        mode,
        `${prefix}tmp:${randomUUID()}`,
        keys.length,
        downs.length,
        limit,
        score,
        member,
        ...keys,
        ...downs,
      ],
      signal,
    );
    const [more, lastScore, lastMember, ...items] = reply;
    return num(more) === 1
      ? { items, cursor: encodeCursor(text(lastScore), text(lastMember)) }
      : { items };
  };

  // One hash read whole by `list`, `desk` and the missed trim: at most 200 open chats per bot,
  // which core checks before one opens, and 200 missed ones.
  const liveChats: AdminLiveChats = {
    async put(chat, options) {
      checkLiveChat(chat);
      await run(
        LIVE_PUT_SCRIPT,
        [
          hashOf(chat.conversationId),
          chatMarkOf(chat.conversationId, chat.target),
          chat.state,
          chat.openedAt,
          chat.activityAt,
          botKey(chat.bot),
          encodeURIComponent(chat.target),
          chat.by === undefined ? '' : `=${encodeURIComponent(chat.by)}`,
          encodeURIComponent(chat.conversationId),
        ],
        options?.signal,
        ttlOf(options),
      );
    },

    async remove(conversationId, target, signal) {
      await run(
        LIVE_REMOVE_SCRIPT,
        [hashOf(conversationId), chatMarkOf(conversationId, target), encodeURIComponent(target)],
        signal,
      );
    },

    async list(query, signal) {
      const limit = checkLimit(query.limit);
      if (query.bots?.length === 0) {
        signal?.throwIfAborted();
        return [];
      }
      const bots = (query.bots ?? []).map(botKey);
      const reply = await run<unknown[]>(LIVE_LIST_SCRIPT, [limit, ...bots], signal);
      return reply.map((value) => liveChatOf(text(value)));
    },

    async attend(who, bots, until, signal) {
      if (!Number.isFinite(until)) throw invalid('An attend must end at a finite time.');
      await run(
        LIVE_ATTEND_SCRIPT,
        [
          who,
          String(Math.min(Math.ceil(until), MAX_SCRIPT_TIME)),
          bots === undefined ? '' : `=${bots.map(botKey).join(',')}`,
        ],
        signal,
      );
    },

    async desk(bot, signal) {
      const [attended, open] = await run<unknown[]>(LIVE_DESK_SCRIPT, [botKey(bot)], signal);
      return { attended: num(attended) === 1, open: num(open) };
    },
  };

  // One hash, `<p>live:settings`, with no expiry: configuration, which delete and sweep leave.
  const liveSettings: AdminLiveSettings = {
    async get(bots, signal) {
      if (!Array.isArray(bots) || bots.length > MAX_SETTINGS_BOTS) {
        throw invalid(`A read of live chat settings asks for at most ${MAX_SETTINGS_BOTS} bots.`);
      }
      const unique = [...new Set(bots)];
      if (unique.length === 0) {
        signal?.throwIfAborted();
        return [];
      }
      const reply = await run<unknown>(LIVE_SETTINGS_GET_SCRIPT, unique.map(botKey), signal);
      const values = Array.isArray(reply) ? reply : [];
      return unique.flatMap((bot, i) => {
        const value: unknown = values[i];
        return typeof value === 'string' ? [liveSettingsOf(bot, text(value))] : [];
      });
    },

    async put(bot, value, expectedVersion, signal) {
      checkLiveSettingsPut(bot, value, expectedVersion);
      const reply = await run<unknown>(
        LIVE_SETTINGS_PUT_SCRIPT,
        [botKey(bot), expectedVersion, JSON.stringify(value)],
        signal,
      );
      const [written, stored] = Array.isArray(reply) ? reply : [];
      const record = typeof stored === 'string' ? liveSettingsOf(bot, text(stored)) : undefined;
      return num(written) === 1 && record ? { written: true, record } : { written: false, record };
    },
  };

  return {
    name: 'upstash',
    liveChats,
    liveSettings,

    async recordTurn(record, options) {
      const at = checkAt(record.at);
      const day = dayNumber(record.at);
      const version = versionOf(record);
      const row = turnRow(record.source, record.bot, record.model, version);
      const u = record.usage;
      const costUsd = costOf(record);
      const split = splitOf(record);
      const counters: [string, number][] = [
        ['turns', 1],
        ['failed', record.outcome === 'failed' ? 1 : 0],
        ['unanswered', record.unanswered ? 1 : 0],
        ...usageCounters(split ? partOf(split, record.model) : u),
        // Web searches (0.9); a day's field without it, written before, reads as 0.
        ['ws', record.webSearchCalls ?? 0],
        // Turns that moved to a fallback model (0.10), the same way.
        ['fb', record.fallback === true ? 1 : 0],
        // Turns whose whole cost is in `cn`: it was reported in full, or there was none.
        [
          'ct',
          !record.costPartial && (costUsd !== undefined || u.inputTokens + u.outputTokens === 0)
            ? 1
            : 0,
        ],
        // Turns that broke off, which count as uncovered in a row without a charge too.
        ['cp', record.costPartial ? 1 : 0],
      ];
      const increments: (string | number)[] = [];
      for (const [metric, value] of counters) {
        const count = whole(value);
        if (count !== 0) increments.push(`${row}${SEP}${metric}`, count);
      }
      // The other models' parts: tokens in their own rows, with no turn.
      for (const part of split ?? []) {
        if (part.model === record.model) continue;
        const other = turnRow(record.source, record.bot, part.model, version);
        for (const [metric, value] of usageCounters(part.usage)) {
          const count = whole(value);
          if (count !== 0) increments.push(`${other}${SEP}${metric}`, count);
        }
      }
      // Also when it is 0: the field's presence says that a turn reported a charge.
      if (costUsd !== undefined) {
        increments.push(`${row}${SEP}cn`, Math.round(costUsd * NANO));
      }
      if (record.newConversation) {
        increments.push(`${botRow(record.source, record.bot, version)}${SEP}conversations`, 1);
      }
      await run(
        TURN_SCRIPT,
        [
          ...owner(record),
          at,
          [
            u.inputTokens,
            u.cachedInputTokens,
            u.cacheWriteTokens,
            u.outputTokens,
            u.reasoningTokens,
          ]
            .map((value) => String(whole(value)))
            .concat([versionKey(version)])
            .join(' '),
          day,
          dayExpiry(day),
          ...increments,
        ],
        options?.signal,
        ttlOf(options),
      );
    },

    async recordRating(record, options) {
      const at = checkAt(record.at);
      const day = dayNumber(record.at);
      const row = botRow(record.source, record.bot, versionOf(record));
      const value =
        record.rating === null
          ? ''
          : [
              at,
              record.rating,
              botKey(record.bot),
              record.source,
              row,
              versionKey(versionOf(record)),
              JSON.stringify(record),
            ].join(SEP);
      await run(
        RATING_SCRIPT,
        [...owner(record), record.itemId, at, record.rating ?? '', value, day, dayExpiry(day), row],
        options?.signal,
        ttlOf(options),
      );
    },

    async recordTranscript(record, options) {
      const at = checkAt(record.at);
      await run(
        TRANSCRIPT_SCRIPT,
        [...owner(record), `${at}${SEP}${record.itemId ?? ''}`, JSON.stringify(record)],
        options?.signal,
        ttlOf(options),
      );
    },

    async count(event, signal) {
      checkAt(event.at);
      const day = dayNumber(event.at);
      const metric = event.kind === 'lead' ? 'leads' : `h.${event.state}`;
      await run(
        COUNT_SCRIPT,
        [
          day,
          dayExpiry(day),
          `${botRow(event.source, event.bot, versionOf(event))}${SEP}${metric}`,
          1,
        ],
        signal,
      );
    },

    async days(range, signal) {
      const { days, sources } = checkRange(range);
      const reply = await run<unknown[][]>(DAYS_SCRIPT, days, signal);
      const turns = new Map<string, Mutable<AdminDayRow>>();
      /** Per row, its reported charges and the turns they cover. */
      const costs = new Map<
        string,
        { nano: number | undefined; covered: number; partial: number }
      >();
      const bots = new Map<string, Mutable<AdminBotDayRow>>();
      for (const [n, ...fields] of reply) {
        const day = dayString(num(n));
        for (let i = 0; i < fields.length; i += 2) {
          const field = text(fields[i]);
          const value = num(fields[i + 1]);
          const cut = field.lastIndexOf(SEP);
          const metric = field.slice(cut + 1);
          // Our own fields: `["t", src, bot, model, version?]` or `["b", src, bot, version?]`.
          const key = JSON.parse(field.slice(0, cut)) as (string | undefined)[];
          const [kind, source, bot = ''] = key as ['t' | 'b', AdminSource, string?];
          const model = kind === 't' ? (key[3] ?? '') : '';
          const version = (kind === 't' ? key[4] : key[3]) ?? 'default';
          if (
            !sources.includes(source) ||
            (range.bot !== undefined && bot !== range.bot) ||
            (range.version !== undefined && version !== range.version)
          ) {
            continue;
          }
          if (kind === 't') {
            const id = JSON.stringify([day, bot, version, model]);
            let row = turns.get(id);
            if (!row) {
              row = {
                day,
                bot,
                version,
                model,
                turns: 0,
                failed: 0,
                unanswered: 0,
                usage: zeroUsage(),
                webSearchCalls: 0,
                fallbackTurns: 0,
              };
              turns.set(id, row);
            }
            if (metric === 'turns' || metric === 'failed' || metric === 'unanswered') {
              row[metric] += value;
            } else if (metric === 'ws') {
              row.webSearchCalls = (row.webSearchCalls ?? 0) + value;
            } else if (metric === 'fb') {
              row.fallbackTurns = (row.fallbackTurns ?? 0) + value;
            } else if (metric === 'cn' || metric === 'ct' || metric === 'cp') {
              const cost = costs.get(id) ?? { nano: undefined, covered: 0, partial: 0 };
              if (metric === 'cn') cost.nano = (cost.nano ?? 0) + value;
              else if (metric === 'ct') cost.covered += value;
              else cost.partial += value;
              costs.set(id, cost);
            } else {
              const usage = usageOf({ [metric]: value });
              row.usage.inputTokens += usage.inputTokens;
              row.usage.cachedInputTokens += usage.cachedInputTokens;
              row.usage.cacheWriteTokens += usage.cacheWriteTokens;
              row.usage.outputTokens += usage.outputTokens;
              row.usage.reasoningTokens += usage.reasoningTokens;
            }
          } else {
            const id = JSON.stringify([day, bot, version]);
            let row = bots.get(id);
            if (!row) {
              row = {
                day,
                bot,
                version,
                conversations: 0,
                up: 0,
                down: 0,
                leads: 0,
                handoffs: { sent: 0, saved: 0, unavailable: 0, failed: 0, limited: 0 },
              };
              bots.set(id, row);
            }
            if (metric.startsWith('h.')) {
              const state = metric.slice(2) as AdminHandoffState;
              if (HANDOFF_STATES.includes(state)) row.handoffs[state] += value;
            } else if (
              metric === 'conversations' ||
              metric === 'up' ||
              metric === 'down' ||
              metric === 'leads'
            ) {
              row[metric] += value;
            }
          }
        }
      }
      for (const [id, { nano, covered, partial }] of costs) {
        const row = turns.get(id);
        if (!row) continue;
        if (nano !== undefined) row.costUsd = nano / NANO;
        const missed = nano === undefined ? partial : row.turns - covered;
        if (missed > 0) row.costUncoveredTurns = missed;
      }
      const result: AdminDays = {
        turns: [...turns.values()].sort(
          (a, b) =>
            by(a.day, b.day) ||
            by(a.bot, b.bot) ||
            by(versionOf(a), versionOf(b)) ||
            by(a.model, b.model),
        ),
        bots: [...bots.values()].sort(
          (a, b) => by(a.day, b.day) || by(a.bot, b.bot) || by(versionOf(a), versionOf(b)),
        ),
      };
      return result;
    },

    async conversations(query, signal) {
      const { days, sources } = checkRange(query);
      const limit = checkLimit(query.limit);
      const index = (order: 't' | 'l' | 'd'): string[] =>
        sources.flatMap((source) =>
          days.map((n) => `${prefix}i:${source}:${n}:${order}${indexSuffix(query)}`),
        );
      const page = await list(
        'c',
        index(query.order === 'tokens' ? 't' : 'l'),
        query.rated === 'down' ? index('d') : [],
        limit,
        query.cursor,
        signal,
      );
      const items = page.items.map((item): AdminConversationSummary => {
        const [id, bot, visitor, ...rest] = item as unknown[];
        const v = rest.slice(0, 11).map(num);
        // A conversation recorded before 0.8 has no version.
        const vk = rest[11] === undefined ? '' : text(rest[11]);
        return {
          conversationId: text(id),
          bot: text(bot),
          version: vk === '' ? 'default' : decodeURIComponent(vk),
          visitor: text(visitor),
          firstAt: v[0] ?? 0,
          lastAt: v[1] ?? 0,
          turns: v[2] ?? 0,
          usage: usageOf({
            i: v[3] ?? 0,
            ci: v[4] ?? 0,
            cw: v[5] ?? 0,
            o: v[6] ?? 0,
            r: v[7] ?? 0,
          }),
          up: v[8] ?? 0,
          down: v[9] ?? 0,
          transcript: (v[10] ?? 0) > 0,
        };
      });
      const result: AdminPage<AdminConversationSummary> =
        page.cursor === undefined ? { items } : { items, cursor: page.cursor };
      return result;
    },

    async ratings(query, signal) {
      const { days, sources } = checkRange(query);
      const limit = checkLimit(query.limit);
      const which = query.rating ?? 'all';
      const keys = sources.flatMap((source) =>
        days.map((n) => `${prefix}q:${source}:${n}:${which}${indexSuffix(query)}`),
      );
      const page = await list('r', keys, [], limit, query.cursor, signal);
      // Written by this store from the core's own records.
      const items = page.items.map((item) => JSON.parse(text(item)) as AdminStoredRating);
      const result: AdminPage<AdminStoredRating> =
        page.cursor === undefined ? { items } : { items, cursor: page.cursor };
      return result;
    },

    async transcript(conversationId, signal) {
      const reply = await run<unknown[]>(TRANSCRIPT_READ_SCRIPT, [hashOf(conversationId)], signal);
      const records = reply.map((value) => JSON.parse(text(value)) as AdminTranscriptRecord);
      return records.sort((a, b) => a.at - b.at);
    },

    async deleteConversation(conversationId, signal) {
      await run(DELETE_SCRIPT, [hashOf(conversationId)], signal);
    },

    async sweep({ recordsBefore, daysBefore, limit }, signal) {
      const day = parseDay(daysBefore);
      if (!Number.isFinite(recordsBefore))
        throw invalid('recordsBefore must be epoch milliseconds.');
      if (!Number.isInteger(limit) || limit < 1)
        throw invalid('A limit must be a positive integer.');
      return num(await run(SWEEP_SCRIPT, [Math.ceil(recordsBefore), day, limit], signal));
    },

    async diagnose(signal): Promise<readonly ConversationStoreCheck[]> {
      try {
        const oldest = num(await run(OLDEST_SCRIPT, [], signal));
        if (oldest < 0) return [{ status: 'ok', title: 'Admin store (Upstash): no records yet' }];
        // Core warns when records outlive admin.retentionDays; this only reports the age.
        const age = Math.floor((Date.now() - oldest) / DAY_MS);
        return [{ status: 'ok', title: `Admin store (Upstash): oldest record ${age} days old` }];
      } catch (error) {
        return [
          {
            status: 'fail',
            title: `Admin store (Upstash) unreachable (${error instanceof Error ? error.name : 'error'})`,
            fix: 'Check UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.',
          },
        ];
      }
    },
  };
}
