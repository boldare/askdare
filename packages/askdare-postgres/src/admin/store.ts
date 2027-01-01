import { createHash } from 'node:crypto';
import type {
  AdminBotDayRow,
  AdminConversationSummary,
  AdminDayRow,
  AdminHandoffState,
  AdminLiveChat,
  AdminLiveChats,
  AdminLiveSettings,
  AdminLiveSettingsRecord,
  AdminRecordKey,
  AdminStore,
  AdminStoredRating,
  AdminTranscriptRecord,
  AdminTurnRecord,
  ConversationStoreCheck,
} from '@boldare/askdare';
import {
  type PostgresConnectionOptions,
  type PostgresPool,
  type PostgresPoolClient,
  queryRows,
} from '../connection';
import { resolvePool } from '../pool';
import { type SchemaStatus, schemaStatus } from '../schema/status';
import {
  checkAt,
  checkLimit,
  checkLiveChat,
  checkLiveSettingsBots,
  checkLiveSettingsPut,
  checkRange,
  checkUntil,
  DAY_MS,
  dayOf,
  decodeCursor,
  encodeCursor,
  parseDay,
  versionOf,
} from './bounds';
import {
  ADMIN_PART,
  BOT_DAYS_TABLE,
  LIVE_ATTENDS_TABLE,
  LIVE_CHATS_TABLE,
  LIVE_MARKS_TABLE,
  LIVE_SETTINGS_TABLE,
  RATINGS_TABLE,
  SUMMARIES_TABLE,
  TRANSCRIPTS_TABLE,
  TURN_DAYS_TABLE,
  TURNS_TABLE,
} from './schema';

/**
 * Where the admin store's database is. Retention is `admin.retentionDays` in `createChatHandler`,
 * applied by the handlers' `sweep()`; `askdare doctor` warns when records outlive it.
 */
export type PostgresAdminStoreOptions = PostgresConnectionOptions;

/**
 * How long a write waits for a lock: a conversation's, held by another write, a delete or a
 * sweep for milliseconds at a time. Bounds a write stuck behind a transaction that never ends.
 */
const LOCK_TIMEOUT = '10s';

/**
 * The first key of the per-conversation advisory lock ("admn"). Two-key advisory locks never
 * collide with `migrate`'s single-key one.
 */
const LOCK_CLASS = 1_684_302_190;

/** Takes the conversation locks for the IDs in `$1`, in one order, so lockers never deadlock. */
const LOCK_CONVERSATIONS = `
select pg_advisory_xact_lock(${LOCK_CLASS}, hashtext(id))
from (select distinct id from unnest($1::text[]) as id) ids
order by hashtext(id)`;

/** The usage columns, in the order of `ChatTokenUsage`'s fields. */
const USAGE_COLUMNS = [
  'input_tokens',
  'cached_input_tokens',
  'cache_write_tokens',
  'output_tokens',
  'reasoning_tokens',
] as const;

/**
 * Sums the records of the conversations in `$1` into their summaries, and deletes the summaries
 * of those with no records left. Run under the conversations' locks, after the change. A
 * conversation's prompt version is its first turn's, else its first record's (ADR-0039).
 */
const SUMMARIZE = `
with records as (
  select conversation_id, at, 0 as kind, bot, visitor, source, version, 1 as turns,
    ${USAGE_COLUMNS.join(', ')}, 0 as up, 0 as down, 0 as transcripts
  from ${TURNS_TABLE} where conversation_id = any($1::text[])
  union all
  select conversation_id, at, 1, bot, visitor, source, version, 0, 0, 0, 0, 0, 0,
    (rating = 'up')::int, (rating = 'down')::int, 0
  from ${RATINGS_TABLE} where conversation_id = any($1::text[])
  union all
  select conversation_id, at, 2, bot, visitor, source, version, 0, 0, 0, 0, 0, 0, 0, 0, 1
  from ${TRANSCRIPTS_TABLE} where conversation_id = any($1::text[])
),
sums as (
  select conversation_id,
    (array_agg(bot order by at, kind))[1] as bot,
    (array_agg(visitor order by at, kind))[1] as visitor,
    (array_agg(source order by at, kind))[1] as source,
    coalesce(
      (array_agg(version order by at) filter (where kind = 0))[1],
      (array_agg(version order by at, kind))[1]
    ) as version,
    min(at) as first_at, max(at) as last_at, sum(turns) as turns,
    ${USAGE_COLUMNS.map((column) => `sum(${column}) as ${column}`).join(', ')},
    sum(up) as up, sum(down) as down, sum(transcripts) as transcripts
  from records group by conversation_id
),
emptied as (
  delete from ${SUMMARIES_TABLE} s
  where s.conversation_id = any($1::text[])
    and not exists (select 1 from sums where sums.conversation_id = s.conversation_id)
)
insert into ${SUMMARIES_TABLE} (conversation_id, bot, visitor, source, version, first_at, last_at,
  turns, ${USAGE_COLUMNS.join(', ')}, up, down, transcripts)
select conversation_id, bot, visitor, source, version, first_at, last_at,
  turns, ${USAGE_COLUMNS.join(', ')}, up, down, transcripts
from sums
on conflict (conversation_id) do update set
  bot = excluded.bot, visitor = excluded.visitor, source = excluded.source,
  version = excluded.version,
  first_at = excluded.first_at, last_at = excluded.last_at, turns = excluded.turns,
  ${USAGE_COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')},
  up = excluded.up, down = excluded.down, transcripts = excluded.transcripts`;

/** Handoff states and their daily-counter columns: only these names reach the SQL. */
const HANDOFF_COLUMNS: Readonly<Record<AdminHandoffState, string>> = {
  sent: 'handoffs_sent',
  saved: 'handoffs_saved',
  unavailable: 'handoffs_unavailable',
  failed: 'handoffs_failed',
  limited: 'handoffs_limited',
};

/**
 * Increments one counter of a bot's and prompt version's day, with `$1` to `$4` the day, bot,
 * version and source; `column` is one of this file's constants.
 */
const bumpBotDay = (column: string): string => `
insert into ${BOT_DAYS_TABLE} (day, bot, version, source, ${column})
values ($1::date, $2, $3, $4, 1)
on conflict (day, bot, version, source) do update set ${column} = ${BOT_DAYS_TABLE}.${column} + 1`;

/** How long a mark keeps a late write of a removed chat out (ADR-0055). */
const MARK_MS = 3_600_000;
/** The most missed chats a bot keeps. A write that leaves more deletes the oldest. */
const MAX_MISSED = 200;
/** The most rows one cleanup statement outside `sweep()` deletes. The next one takes the rest. */
const CLEANUP_BATCH = 100;

/** SHA-256 of `parts` as JSON, hex: a mark holds this, never a conversation ID or a target. */
const markOf = (...parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** A state's place in the order it moves in: `waiting`, `live`, `missed`. */
const stateRank = (state: string): string =>
  `array_position(array['waiting', 'live', 'missed'], ${state})`;

/**
 * Writes a live chat unless a mark in `$8` holds at `$9` (now). With the stored entry's target it
 * merges. With another, it replaces the entry only when it opened later (ADR-0055). Returns the
 * row when one was written.
 */
const PUT_LIVE_CHAT = `
insert into ${LIVE_CHATS_TABLE} as c
  (conversation_id, target, bot, state, opened_at, activity_at, by_name)
select $1::text, $2::text, $3::text, $4::text, $5::bigint, $6::bigint, $7::text
where not exists (
  select 1 from ${LIVE_MARKS_TABLE} where hash = any($8::text[]) and expires_at > $9::bigint
)
on conflict (conversation_id) do update set
  target = excluded.target,
  bot = case when c.target = excluded.target then c.bot else excluded.bot end,
  state = case
    when c.target <> excluded.target then excluded.state
    when ${stateRank('excluded.state')} > ${stateRank('c.state')} then excluded.state
    else c.state
  end,
  opened_at = case when c.target = excluded.target then c.opened_at else excluded.opened_at end,
  activity_at = case
    when c.target = excluded.target then greatest(c.activity_at, excluded.activity_at)
    else excluded.activity_at
  end,
  by_name = case
    when c.target <> excluded.target then excluded.by_name
    when excluded.by_name is not null and excluded.activity_at >= c.activity_at
      then excluded.by_name
    else c.by_name
  end
where c.target = excluded.target or excluded.opened_at > c.opened_at
returning bot, state`;

/**
 * Deletes the missed chats of bot `$1` beyond the newest `$2`, at most `$3` at a time. Rows another
 * write holds are left for the next trim, so two trims never wait for each other.
 */
const TRIM_MISSED = `
delete from ${LIVE_CHATS_TABLE} where ctid = any(array(
  select ctid from ${LIVE_CHATS_TABLE}
  where conversation_id = any(array(
    select conversation_id from ${LIVE_CHATS_TABLE}
    where bot = $1 and state = 'missed'
    order by opened_at desc, conversation_id desc
    offset $2 limit $3
  ))
  for update skip locked
))`;

/** Marks hash `$1` until `$2`, never shortening a mark that lasts longer. */
const MARK = `
insert into ${LIVE_MARKS_TABLE} (hash, expires_at) values ($1, $2)
on conflict (hash) do update
  set expires_at = greatest(${LIVE_MARKS_TABLE}.expires_at, excluded.expires_at)`;

interface LiveChatRow {
  readonly conversation_id: string;
  readonly target: string;
  readonly bot: string;
  readonly state: AdminLiveChat['state'];
  readonly opened_at: number;
  readonly activity_at: number;
  readonly by_name: string | null;
}
const liveChatOf = (row: LiveChatRow): AdminLiveChat => ({
  bot: row.bot,
  conversationId: row.conversation_id,
  target: row.target,
  state: row.state,
  openedAt: Number(row.opened_at),
  activityAt: Number(row.activity_at),
  ...(row.by_name === null ? {} : { by: row.by_name }),
});

/** A bot's live chat settings as stored (ADR-0057): `fields` is JSON text, keys in their order. */
interface LiveSettingsRow {
  readonly bot: string;
  readonly version: number;
  readonly fields: string;
}
const liveSettingsOf = (row: LiveSettingsRow): AdminLiveSettingsRecord => ({
  bot: row.bot,
  version: Number(row.version),
  fields: JSON.parse(row.fields) as AdminLiveSettingsRecord['fields'],
});
const LIVE_SETTINGS_COLUMNS = 'bot, version::float8 as version, fields';
/** The first write of a bot's settings: nothing when another write came first. */
const INSERT_LIVE_SETTINGS = `
insert into ${LIVE_SETTINGS_TABLE} (bot, version, fields) values ($1, 1, $2)
on conflict (bot) do nothing
returning ${LIVE_SETTINGS_COLUMNS}`;
/** A later write, only over the version read. Never an upsert, which would create a bot. */
const UPDATE_LIVE_SETTINGS = `
update ${LIVE_SETTINGS_TABLE} set version = $3::bigint + 1, fields = $2
where bot = $1 and version = $3::bigint
returning ${LIVE_SETTINGS_COLUMNS}`;

/** U+FFFD, the replacement character. */
const REPLACEMENT = String.fromCodePoint(0xfffd);
/** Lone surrogates, which `text` and `jsonb` refuse like NUL characters. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/** A string Postgres stores: NUL and lone surrogates become U+FFFD, so one never fails a write. */
const storable = (value: string): string =>
  value.replace(LONE_SURROGATE, REPLACEMENT).replaceAll('\0', REPLACEMENT);
const storableJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'string' ? storable(inner) : inner,
  );
/** `jsonb` as the pool hands it back: parsed, or text with custom type parsers. */
const parsed = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : value);

/** Epoch milliseconds of a `bigint` column, as a plain number whatever the pool's parsers. */
const ms = (column: string): string => `${column}::float8 as ${column}`;
/** A summed `bigint` column, as a plain number. */
const total = (column: string): string => `coalesce(sum(${column}), 0)::float8 as ${column}`;

interface UsageRow {
  readonly input_tokens: number;
  readonly cached_input_tokens: number;
  readonly cache_write_tokens: number;
  readonly output_tokens: number;
  readonly reasoning_tokens: number;
}
const usageOf = (row: UsageRow): AdminDayRow['usage'] => ({
  inputTokens: Number(row.input_tokens),
  cachedInputTokens: Number(row.cached_input_tokens),
  cacheWriteTokens: Number(row.cache_write_tokens),
  outputTokens: Number(row.output_tokens),
  reasoningTokens: Number(row.reasoning_tokens),
});

/** A turn's web searches as a whole count of 0 or more; anything else counts as none. */
const searchesOf = (record: AdminTurnRecord): number => {
  const calls = record.webSearchCalls;
  return typeof calls === 'number' && Number.isFinite(calls) && calls > 0 ? Math.round(calls) : 0;
};

/** The highest charge a turn is taken to have, in US dollars: more is a broken report. */
const MAX_COST = 1_000_000;
/** A turn's reported charge, or null for none; anything but an amount counts as none. */
const costOf = ({ costUsd }: AdminTurnRecord): number | null =>
  typeof costUsd === 'number' && costUsd >= 0 && costUsd <= MAX_COST ? costUsd : null;

type Usage = AdminTurnRecord['usage'];
type UsageSplit = NonNullable<AdminTurnRecord['usageByModel']>;

const USAGE_FIELDS = [
  'inputTokens',
  'cachedInputTokens',
  'cacheWriteTokens',
  'outputTokens',
  'reasoningTokens',
] as const;

/** A usage's counts in the order of `USAGE_COLUMNS`. */
const tokensOf = (usage: Usage): number[] => USAGE_FIELDS.map((field) => usage[field]);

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
const hasTokens = (usage: Usage): boolean => USAGE_FIELDS.some((field) => usage[field] > 0);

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

/** A daily row's known cost, and how many of its turns that may miss a part of. */
const costFields = (row: {
  readonly turns: number;
  readonly cost_turns: number;
  readonly cost_partial_turns: number;
  readonly cost_usd: number | null;
}): Pick<AdminDayRow, 'costUsd' | 'costUncoveredTurns'> => {
  const uncovered =
    row.cost_usd === null
      ? Number(row.cost_partial_turns)
      : Number(row.turns) - Number(row.cost_turns);
  return {
    ...(row.cost_usd === null ? {} : { costUsd: Number(row.cost_usd) }),
    ...(uncovered > 0 ? { costUncoveredTurns: uncovered } : {}),
  };
};

interface KeyRow {
  readonly conversation_id: string;
  readonly at: number;
  readonly bot: string;
  readonly version: string;
  readonly visitor: string;
  readonly source: 'chat' | 'console';
}
const keyOf = (row: KeyRow): AdminRecordKey => ({
  bot: row.bot,
  conversationId: row.conversation_id,
  visitor: row.visitor,
  at: Number(row.at),
  source: row.source,
});

interface RatingRow extends KeyRow {
  readonly item_id: string;
  readonly rating: 'up' | 'down';
  readonly comment: string | null;
}
const ratingOf = (row: RatingRow): AdminStoredRating => ({
  ...keyOf(row),
  version: row.version,
  itemId: row.item_id,
  rating: row.rating,
  ...(row.comment === null ? {} : { comment: row.comment }),
});

interface TranscriptRow extends KeyRow {
  readonly item_id: string;
  readonly input: string;
  readonly attachments: number;
  readonly answer: string | null;
  readonly citations: unknown;
  readonly check: AdminTranscriptRecord['check'] | null;
  readonly reason: AdminTranscriptRecord['reason'];
}
const transcriptOf = (row: TranscriptRow): AdminTranscriptRecord => ({
  ...keyOf(row),
  version: row.version,
  ...(row.item_id === '' ? {} : { itemId: row.item_id }),
  input: row.input,
  attachments: Number(row.attachments),
  answer: row.answer ?? undefined,
  // Our own rows, written by `recordTranscript` from the port's citations.
  citations: parsed(row.citations) as AdminTranscriptRecord['citations'],
  ...(row.check === null ? {} : { check: row.check }),
  reason: row.reason,
});

interface SummaryRow extends UsageRow {
  readonly conversation_id: string;
  readonly bot: string;
  readonly version: string;
  readonly visitor: string;
  readonly first_at: number;
  readonly last_at: number;
  readonly turns: number;
  readonly tokens: number;
  readonly up: number;
  readonly down: number;
  readonly transcript: boolean;
}

/** Runs `work` in a transaction on one connection, and rolls it back when anything throws. */
async function transaction<T>(
  pool: PostgresPool,
  work: (client: PostgresPoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    // `set local` ends with the transaction, so a pool the app passes keeps its own settings.
    await client.query(`begin; set local lock_timeout = '${LOCK_TIMEOUT}'`);
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      // A connection that can't roll back is closed rather than handed back to the pool.
      broken = true;
    }
    throw error;
  } finally {
    client.release(broken);
  }
}

/** The error's code only: a message can name the host or the database user. */
const errorCode = (error: unknown): string => {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  return typeof code === 'string' && /^[A-Z0-9_]{1,32}$/i.test(code) ? ` (${code})` : '';
};

/**
 * Admin records in your own Postgres (ADR-0032): usage, ratings, transcripts and daily counters
 * for the admin console and `@boldare/askdare-admin`'s dashboard. Run `migrate` first (its `admin`
 * part); the store never changes the schema itself. On one `DATABASE_URL` it shares the pool of
 * `postgresConversations()`.
 *
 * ```ts
 * import { postgresAdminStore, postgresConversations } from '@boldare/askdare-postgres';
 *
 * export const { GET, POST, DELETE, sweep } = createChatHandler({
 *   bots: [bot],
 *   conversations: postgresConversations(),
 *   admin: { store: postgresAdminStore() }, // DATABASE_URL, or { url } or { pool }
 * });
 * ```
 *
 * Core writes the records and deletes them with their conversation; `sweep()` on the handlers
 * applies the retention. The store logs nothing.
 */
export function postgresAdminStore(
  options: PostgresAdminStoreOptions = {},
): AdminStore & Required<Pick<AdminStore, 'diagnose'>> {
  // Resolved on first use, so a build that loads the route without DATABASE_URL doesn't fail.
  let pool: PostgresPool | undefined;
  const db = (): PostgresPool => {
    pool ??= resolvePool(options);
    return pool;
  };

  /** `work` under the conversation's lock, followed by summing its records into its summary. */
  const underLock = (
    conversationId: string,
    work: (client: PostgresPoolClient) => Promise<boolean>,
  ): Promise<void> =>
    transaction(db(), async (client) => {
      await client.query(LOCK_CONVERSATIONS, [[conversationId]]);
      if (await work(client)) await client.query(SUMMARIZE, [[conversationId]]);
    });

  /** Deletes up to `limit` rows of `table` matching `where` (`$1`), skipping locked ones. */
  const deleteBatch = async (
    table: string,
    where: string,
    bound: unknown,
    limit: number,
    returning: string,
  ): Promise<readonly Record<string, string>[]> => {
    const result = await db().query(
      `delete from ${table} where ctid = any(array(
         select ctid from ${table} where ${where} limit $2 for update skip locked
       )) returning ${returning}`,
      [bound, limit],
    );
    return result.rows as Record<string, string>[];
  };

  // Each write runs under the conversation's lock, as `deleteConversation` does, so a write can't
  // land between a delete and its mark. "Now" is this process's clock, never the database's.
  const liveChats: AdminLiveChats = {
    async put(chat, options) {
      options?.signal?.throwIfAborted();
      checkLiveChat(chat);
      const marks = [markOf(chat.conversationId), markOf(chat.conversationId, chat.target)];
      await transaction(db(), async (client) => {
        await client.query(LOCK_CONVERSATIONS, [[chat.conversationId]]);
        const [written] = await queryRows<{ bot: string; state: string }>(client, PUT_LIVE_CHAT, [
          chat.conversationId,
          storable(chat.target),
          chat.bot,
          chat.state,
          chat.openedAt,
          chat.activityAt,
          chat.by === undefined ? null : storable(chat.by),
          marks,
          Date.now(),
        ]);
        if (written?.state === 'missed') {
          await client.query(TRIM_MISSED, [written.bot, MAX_MISSED, CLEANUP_BATCH]);
        }
      });
    },

    async remove(conversationId, target, signal) {
      signal?.throwIfAborted();
      await transaction(db(), async (client) => {
        await client.query(LOCK_CONVERSATIONS, [[conversationId]]);
        await client.query(
          `delete from ${LIVE_CHATS_TABLE} where conversation_id = $1 and target = $2`,
          [conversationId, storable(target)],
        );
        await client.query(MARK, [markOf(conversationId, target), Date.now() + MARK_MS]);
      });
    },

    async list(query, signal) {
      signal?.throwIfAborted();
      const limit = checkLimit(query.limit);
      if (query.bots?.length === 0) return [];
      const rows = await queryRows<LiveChatRow>(
        db(),
        `select conversation_id, target, bot, state, ${ms('opened_at')}, ${ms('activity_at')},
           by_name
         from ${LIVE_CHATS_TABLE}
         where $1::text[] is null or bot = any($1::text[])
         order by state = 'missed',
           case when state = 'missed' then -opened_at else opened_at end, conversation_id
         limit $2`,
        [query.bots === undefined ? null : [...query.bots], limit],
      );
      return rows.map(liveChatOf);
    },

    async attend(who, bots, until, signal) {
      signal?.throwIfAborted();
      const end = checkUntil(until);
      const now = Date.now();
      await db().query(
        `delete from ${LIVE_ATTENDS_TABLE} where ctid = any(array(
           select ctid from ${LIVE_ATTENDS_TABLE} where until_at <= $1 limit $2
         ))`,
        [now, CLEANUP_BATCH],
      );
      if (end <= now) {
        await db().query(`delete from ${LIVE_ATTENDS_TABLE} where who = $1`, [storable(who)]);
        return;
      }
      await db().query(
        `insert into ${LIVE_ATTENDS_TABLE} (who, bots, until_at) values ($1, $2, $3)
         on conflict (who) do update set bots = excluded.bots, until_at = excluded.until_at`,
        [storable(who), bots === undefined ? null : [...bots], end],
      );
    },

    async desk(bot, signal) {
      signal?.throwIfAborted();
      const [row] = await queryRows<{ open: number; attended: boolean }>(
        db(),
        `select
           (select count(*) from ${LIVE_CHATS_TABLE}
            where bot = $1 and state <> 'missed')::float8 as open,
           exists (select 1 from ${LIVE_ATTENDS_TABLE}
            where until_at > $2 and (bots is null or $1 = any(bots))) as attended`,
        [bot, Date.now()],
      );
      return { attended: row?.attended === true, open: Number(row?.open ?? 0) };
    },
  };

  // One statement each, so a put is one compare-and-set: of two with the same version, the second
  // waits for the first's row and then matches nothing.
  const liveSettings: AdminLiveSettings = {
    async get(bots, signal) {
      signal?.throwIfAborted();
      checkLiveSettingsBots(bots);
      if (bots.length === 0) return [];
      const rows = await queryRows<LiveSettingsRow>(
        db(),
        `select ${LIVE_SETTINGS_COLUMNS} from ${LIVE_SETTINGS_TABLE} where bot = any($1::text[])`,
        [[...bots]],
      );
      return rows.map(liveSettingsOf);
    },

    async put(bot, value, expectedVersion, signal) {
      signal?.throwIfAborted();
      checkLiveSettingsPut(bot, value, expectedVersion);
      const fields = storableJson(value);
      const [written] =
        expectedVersion === 0
          ? await queryRows<LiveSettingsRow>(db(), INSERT_LIVE_SETTINGS, [bot, fields])
          : await queryRows<LiveSettingsRow>(db(), UPDATE_LIVE_SETTINGS, [
              bot,
              fields,
              expectedVersion,
            ]);
      if (written) return { written: true, record: liveSettingsOf(written) };
      const [stored] = await queryRows<LiveSettingsRow>(
        db(),
        `select ${LIVE_SETTINGS_COLUMNS} from ${LIVE_SETTINGS_TABLE} where bot = $1`,
        [bot],
      );
      return { written: false, record: stored && liveSettingsOf(stored) };
    },
  };

  return {
    name: 'postgres',
    liveChats,
    liveSettings,

    async recordTurn(record, options) {
      // Records are kept until `sweep()`: no expiry of their own, so `retentionDays` isn't needed.
      options?.signal?.throwIfAborted();
      const at = checkAt(record.at);
      const day = dayOf(at);
      const version = versionOf(record);
      const { usage } = record;
      const costUsd = costOf(record);
      const detail = {
        durationMs: record.durationMs,
        outcome: record.outcome,
        finishReason: record.finishReason,
        errorCode: record.errorCode,
        steps: record.steps,
        tools: record.tools.map(({ name, outcome }) => ({ name, outcome })),
        citations: record.citations,
        check: record.check,
        newConversation: record.newConversation,
        unanswered: record.unanswered,
        webSearchCalls: record.webSearchCalls,
        fallback: record.fallback === true ? true : undefined,
        costUsd: costUsd ?? undefined,
        costPartial: record.costPartial,
      };
      const searches = searchesOf(record);
      const covered =
        !record.costPartial && (costUsd !== null || usage.inputTokens + usage.outputTokens === 0);
      const tokens = tokensOf(usage);
      const split = splitOf(record);
      // The turn counts in its model's row only. Rows go in the order of their model, so two turns
      // that touch the same rows never wait for each other in turn.
      const days: (string | number | null)[][] = [
        [
          day,
          record.bot,
          record.model,
          record.source,
          1,
          record.outcome === 'failed' ? 1 : 0,
          record.unanswered ? 1 : 0,
          ...tokensOf(split ? partOf(split, record.model) : usage),
          version,
          searches,
          costUsd,
          covered ? 1 : 0,
          record.costPartial ? 1 : 0,
          record.fallback === true ? 1 : 0,
        ],
        ...(split ?? [])
          .filter((part) => part.model !== record.model && hasTokens(part.usage))
          .map((part) => [
            day,
            record.bot,
            part.model,
            record.source,
            0,
            0,
            0,
            ...tokensOf(part.usage),
            version,
            0,
            null,
            0,
            0,
            0,
          ]),
      ].sort((a, b) => (String(a[2]) < String(b[2]) ? -1 : String(a[2]) > String(b[2]) ? 1 : 0));
      await underLock(record.conversationId, async (client) => {
        const inserted = await client.query(
          `insert into ${TURNS_TABLE} (conversation_id, at, bot, visitor, source, model,
             ${USAGE_COLUMNS.join(', ')}, detail, version)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)
           on conflict (conversation_id, at) do nothing`,
          [
            record.conversationId,
            at,
            record.bot,
            record.visitor,
            record.source,
            record.model,
            ...tokens,
            storableJson(detail),
            version,
          ],
        );
        // The same turn again: already written and counted.
        if (inserted.rowCount === 0) return false;
        for (const values of days) {
          await client.query(
            `insert into ${TURN_DAYS_TABLE} (day, bot, model, source, turns, failed, unanswered,
               ${USAGE_COLUMNS.join(', ')}, version, web_search_calls, cost_usd, cost_turns,
               cost_partial_turns, fallback_turns)
             values ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15::float8, $16, $17, $18)
             on conflict (day, bot, version, model, source) do update set
               turns = ${TURN_DAYS_TABLE}.turns + excluded.turns,
               failed = ${TURN_DAYS_TABLE}.failed + excluded.failed,
               unanswered = ${TURN_DAYS_TABLE}.unanswered + excluded.unanswered,
               web_search_calls = ${TURN_DAYS_TABLE}.web_search_calls + excluded.web_search_calls,
               fallback_turns = ${TURN_DAYS_TABLE}.fallback_turns + excluded.fallback_turns,
               cost_usd = case
                 when ${TURN_DAYS_TABLE}.cost_usd is null then excluded.cost_usd
                 else ${TURN_DAYS_TABLE}.cost_usd + coalesce(excluded.cost_usd, 0)
               end,
               cost_turns = ${TURN_DAYS_TABLE}.cost_turns + excluded.cost_turns,
               cost_partial_turns =
                 ${TURN_DAYS_TABLE}.cost_partial_turns + excluded.cost_partial_turns,
               ${USAGE_COLUMNS.map((column) => `${column} = ${TURN_DAYS_TABLE}.${column} + excluded.${column}`).join(', ')}`,
            values,
          );
        }
        if (record.newConversation) {
          await client.query(bumpBotDay('conversations'), [
            day,
            record.bot,
            version,
            record.source,
          ]);
        }
        return true;
      });
    },

    async recordRating(record, options) {
      options?.signal?.throwIfAborted();
      const at = checkAt(record.at);
      if (record.rating !== null && record.rating !== 'up' && record.rating !== 'down') {
        throw new Error('[askdare-postgres] A rating must be up, down or null.');
      }
      await underLock(record.conversationId, async (client) => {
        const [stored] = await queryRows<{
          day: string;
          bot: string;
          version: string;
          source: string;
          rating: 'up' | 'down';
        }>(
          client,
          `delete from ${RATINGS_TABLE} where conversation_id = $1 and item_id = $2
           returning to_char(to_timestamp(at / 1000.0) at time zone 'UTC', 'YYYY-MM-DD') as day,
             bot, version, source, rating`,
          [record.conversationId, record.itemId],
        );
        if (stored) {
          // The rating is no longer counted on its day; a daily row already swept stays gone.
          const column = stored.rating === 'up' ? 'up' : 'down';
          await client.query(
            `update ${BOT_DAYS_TABLE} set ${column} = greatest(${column} - 1, 0)
             where day = $1::date and bot = $2 and version = $3 and source = $4`,
            [stored.day, stored.bot, stored.version, stored.source],
          );
        }
        if (record.rating !== null) {
          await client.query(
            `insert into ${RATINGS_TABLE} (conversation_id, item_id, at, bot, visitor, source,
               rating, comment, version)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              record.conversationId,
              record.itemId,
              at,
              record.bot,
              record.visitor,
              record.source,
              record.rating,
              record.comment === undefined ? null : storable(record.comment),
              versionOf(record),
            ],
          );
          await client.query(bumpBotDay(record.rating === 'up' ? 'up' : 'down'), [
            dayOf(at),
            record.bot,
            versionOf(record),
            record.source,
          ]);
        }
        return stored !== undefined || record.rating !== null;
      });
    },

    async recordTranscript(record, options) {
      options?.signal?.throwIfAborted();
      const at = checkAt(record.at);
      await underLock(record.conversationId, async (client) => {
        await client.query(
          `insert into ${TRANSCRIPTS_TABLE} (conversation_id, at, item_id, bot, visitor, source,
             input, attachments, answer, citations, "check", reason, version)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13)
           on conflict (conversation_id, at, item_id) do update set
             bot = excluded.bot, visitor = excluded.visitor, source = excluded.source,
             version = excluded.version,
             input = excluded.input, attachments = excluded.attachments,
             answer = excluded.answer, citations = excluded.citations,
             "check" = excluded."check", reason = excluded.reason`,
          [
            record.conversationId,
            at,
            record.itemId ?? '',
            record.bot,
            record.visitor,
            record.source,
            storable(record.input),
            record.attachments,
            record.answer === undefined ? null : storable(record.answer),
            storableJson(record.citations.map(({ index, title, url }) => ({ index, title, url }))),
            record.check ?? null,
            record.reason,
            versionOf(record),
          ],
        );
        return true;
      });
    },

    async count(event, signal) {
      signal?.throwIfAborted();
      const at = checkAt(event.at);
      let column: string | undefined;
      if (event.kind === 'lead') column = 'leads';
      else if (event.kind === 'handoff' && Object.hasOwn(HANDOFF_COLUMNS, event.state)) {
        column = HANDOFF_COLUMNS[event.state];
      }
      if (column === undefined) throw new Error('[askdare-postgres] Unknown count event.');
      await db().query(bumpBotDay(column), [dayOf(at), event.bot, versionOf(event), event.source]);
    },

    async days(range, signal) {
      signal?.throwIfAborted();
      const { from, to, bot, version, source } = checkRange(range);
      const where = `day between $1::date and $2::date
        and ($3::text is null or bot = $3) and ($4::text is null or source = $4)
        and ($5::text is null or version = $5)`;
      const values = [from, to, bot, source, version];
      const turnRows = await queryRows<
        UsageRow & {
          day: string;
          bot: string;
          version: string;
          model: string;
          turns: number;
          failed: number;
          unanswered: number;
          web_search_calls: number;
          fallback_turns: number;
          cost_turns: number;
          cost_partial_turns: number;
          cost_usd: number | null;
        }
      >(
        db(),
        `select to_char(day, 'YYYY-MM-DD') as day, bot, version, model,
           ${['turns', 'failed', 'unanswered', 'web_search_calls', 'fallback_turns', 'cost_turns', 'cost_partial_turns', ...USAGE_COLUMNS].map(total).join(', ')},
           sum(cost_usd)::float8 as cost_usd
         from ${TURN_DAYS_TABLE} where ${where}
         group by day, bot, version, model order by day, bot, version, model`,
        values,
      );
      signal?.throwIfAborted();
      const counters = [
        'conversations',
        'up',
        'down',
        'leads',
        ...Object.values(HANDOFF_COLUMNS),
      ] as const;
      const botRows = await queryRows<
        { day: string; bot: string; version: string } & Record<string, number>
      >(
        db(),
        `select to_char(day, 'YYYY-MM-DD') as day, bot, version, ${counters.map(total).join(', ')}
         from ${BOT_DAYS_TABLE} where ${where}
         group by day, bot, version order by day, bot, version`,
        values,
      );
      const handoffs = (row: Record<string, number>): AdminBotDayRow['handoffs'] => ({
        sent: Number(row['handoffs_sent']),
        saved: Number(row['handoffs_saved']),
        unavailable: Number(row['handoffs_unavailable']),
        failed: Number(row['handoffs_failed']),
        limited: Number(row['handoffs_limited']),
      });
      return {
        turns: turnRows.map(
          (row): AdminDayRow => ({
            day: row.day,
            bot: row.bot,
            version: row.version,
            model: row.model,
            turns: Number(row.turns),
            failed: Number(row.failed),
            unanswered: Number(row.unanswered),
            usage: usageOf(row),
            webSearchCalls: Number(row.web_search_calls),
            fallbackTurns: Number(row.fallback_turns),
            ...costFields(row),
          }),
        ),
        bots: botRows.map(
          (row): AdminBotDayRow => ({
            day: row.day,
            bot: row.bot,
            version: row.version,
            conversations: Number(row['conversations']),
            up: Number(row['up']),
            down: Number(row['down']),
            leads: Number(row['leads']),
            handoffs: handoffs(row),
          }),
        ),
      };
    },

    async conversations(query, signal) {
      signal?.throwIfAborted();
      const { start, end, bot, version, source } = checkRange(query);
      const limit = checkLimit(query.limit);
      const byTokens = query.order === 'tokens';
      if (!byTokens && query.order !== 'latest') {
        throw new Error('[askdare-postgres] An order must be tokens or latest.');
      }
      // Keyset paging: the sort key of the last item returned. Ties go to the latest activity,
      // then to the conversation ID.
      let after: readonly [number | null, number | null, string | null] = [null, null, null];
      if (query.cursor !== undefined) {
        after = byTokens
          ? decodeCursor(query.cursor, 'ct', ['number', 'number', 'string'] as const)
          : [null, ...decodeCursor(query.cursor, 'cl', ['number', 'string'] as const)];
      }
      const keyset = byTokens
        ? `($7::bigint is null or tokens < $7 or (tokens = $7 and
             (last_at < $8 or (last_at = $8 and conversation_id > $9))))`
        : `$7::bigint is null and ($8::bigint is null or last_at < $8 or (last_at = $8 and conversation_id > $9))`;
      const rows = await queryRows<SummaryRow>(
        db(),
        `select conversation_id, bot, version, visitor, ${['first_at', 'last_at', 'turns', 'tokens', ...USAGE_COLUMNS, 'up', 'down'].map(ms).join(', ')},
           transcripts > 0 as transcript
         from ${SUMMARIES_TABLE}
         where first_at >= $1 and first_at < $2
           and ($3::text is null or bot = $3) and ($4::text is null or source = $4)
           and ($5::text is null or version = $5)
           and (not $6 or down > 0) and ${keyset}
         order by ${byTokens ? 'tokens desc, ' : ''}last_at desc, conversation_id
         limit $10`,
        [start, end, bot, source, version, query.rated === 'down', ...after, limit + 1],
      );
      const items = rows.slice(0, limit).map(
        (row): AdminConversationSummary => ({
          conversationId: row.conversation_id,
          bot: row.bot,
          version: row.version,
          visitor: row.visitor,
          firstAt: Number(row.first_at),
          lastAt: Number(row.last_at),
          turns: Number(row.turns),
          usage: usageOf(row),
          up: Number(row.up),
          down: Number(row.down),
          transcript: row.transcript,
        }),
      );
      const last = rows[limit - 1];
      if (rows.length <= limit || !last) return { items };
      const cursor = byTokens
        ? encodeCursor('ct', [Number(last.tokens), Number(last.last_at), last.conversation_id])
        : encodeCursor('cl', [Number(last.last_at), last.conversation_id]);
      return { items, cursor };
    },

    async ratings(query, signal) {
      signal?.throwIfAborted();
      const { start, end, bot, version, source } = checkRange(query);
      const limit = checkLimit(query.limit);
      const rating = query.rating ?? null;
      if (rating !== null && rating !== 'up' && rating !== 'down') {
        throw new Error('[askdare-postgres] A rating must be up or down.');
      }
      const after =
        query.cursor === undefined
          ? [null, null, null]
          : decodeCursor(query.cursor, 'r', ['number', 'string', 'string'] as const);
      const rows = await queryRows<RatingRow>(
        db(),
        `select conversation_id, item_id, ${ms('at')}, bot, version, visitor, source, rating,
           comment
         from ${RATINGS_TABLE}
         where at >= $1 and at < $2
           and ($3::text is null or bot = $3) and ($4::text is null or source = $4)
           and ($5::text is null or rating = $5) and ($6::text is null or version = $6)
           and ($7::bigint is null or at < $7
             or (at = $7 and (conversation_id, item_id) > ($8::text, $9::text)))
         order by at desc, conversation_id, item_id
         limit $10`,
        [start, end, bot, source, rating, version, ...after, limit + 1],
      );
      const items = rows.slice(0, limit).map(ratingOf);
      const last = rows[limit - 1];
      if (rows.length <= limit || !last) return { items };
      return {
        items,
        cursor: encodeCursor('r', [Number(last.at), last.conversation_id, last.item_id]),
      };
    },

    async transcript(conversationId, signal) {
      signal?.throwIfAborted();
      const rows = await queryRows<TranscriptRow>(
        db(),
        `select conversation_id, ${ms('at')}, item_id, bot, version, visitor, source, input,
           attachments, answer, citations, "check", reason
         from ${TRANSCRIPTS_TABLE} where conversation_id = $1
         order by at, item_id`,
        [conversationId],
      );
      return rows.map(transcriptOf);
    },

    async deleteConversation(conversationId, signal) {
      signal?.throwIfAborted();
      await transaction(db(), async (client) => {
        await client.query(LOCK_CONVERSATIONS, [[conversationId]]);
        for (const table of [
          TURNS_TABLE,
          RATINGS_TABLE,
          TRANSCRIPTS_TABLE,
          SUMMARIES_TABLE,
          LIVE_CHATS_TABLE,
        ]) {
          await client.query(`delete from ${table} where conversation_id = $1`, [conversationId]);
        }
        await client.query(MARK, [markOf(conversationId), Date.now() + MARK_MS]);
      });
    },

    async sweep({ recordsBefore, daysBefore, limit }, signal) {
      signal?.throwIfAborted();
      parseDay(daysBefore);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('[askdare-postgres] A limit must be a positive integer.');
      }
      if (!Number.isFinite(recordsBefore) || Math.abs(recordsBefore) > 8.64e15) {
        throw new Error('[askdare-postgres] recordsBefore must be epoch milliseconds.');
      }
      // Records have whole-millisecond times: before x is before its ceiling.
      const before = Math.ceil(recordsBefore);
      let left = limit;
      // The list of live chats first, so a schema without it fails every sweep, not some.
      const now = Date.now();
      for (const [table, where, bound] of [
        [LIVE_CHATS_TABLE, 'activity_at < $1', before],
        [LIVE_MARKS_TABLE, 'expires_at <= $1', now],
        [LIVE_ATTENDS_TABLE, 'until_at <= $1', now],
      ] as const) {
        if (left === 0) break;
        signal?.throwIfAborted();
        left -= (await deleteBatch(table, where, bound, left, '1 as one')).length;
      }
      const touched = new Set<string>();
      // Then records, each delete a statement of its own: holding record locks while waiting for
      // a conversation's lock could deadlock with a write replacing the same rating.
      for (const table of [TURNS_TABLE, RATINGS_TABLE, TRANSCRIPTS_TABLE]) {
        if (left === 0) break;
        signal?.throwIfAborted();
        const rows = await deleteBatch(table, 'at < $1', before, left, 'conversation_id');
        left -= rows.length;
        for (const row of rows) touched.add(row['conversation_id'] as string);
      }
      if (touched.size > 0) {
        const ids = [...touched];
        await transaction(db(), async (client) => {
          await client.query(LOCK_CONVERSATIONS, [ids]);
          await client.query(SUMMARIZE, [ids]);
        });
      }
      if (left > 0) {
        // Every record before the cutoff is gone, so is every summary that ended before it (one a
        // sweep left behind when it stopped between the two steps above).
        await db().query(`delete from ${SUMMARIES_TABLE} where last_at < $1`, [before]);
      }
      // Then daily rows, which hold no conversation or visitor and so need no lock.
      for (const table of [TURN_DAYS_TABLE, BOT_DAYS_TABLE]) {
        if (left === 0) break;
        signal?.throwIfAborted();
        const rows = await deleteBatch(table, 'day < $1::date', daysBefore, left, '1 as one');
        left -= rows.length;
      }
      return limit - left;
    },

    async diagnose(signal) {
      signal?.throwIfAborted();
      let status: SchemaStatus;
      try {
        status = await schemaStatus(db(), ADMIN_PART);
      } catch (error) {
        return [
          {
            status: 'fail',
            title: `Postgres admin store: the database can't be reached${errorCode(error)}.`,
            fix: 'Check DATABASE_URL (or the url or pool you pass to postgresAdminStore), and that the database accepts connections from this server.',
          },
        ];
      }
      if (status.state === 'behind') {
        return [
          {
            status: 'fail',
            title: `Postgres admin store: the schema is at version ${status.current}; this version of @boldare/askdare-postgres needs ${status.latest}.`,
            fix: 'Run `npx askdare-postgres migrate` before this code serves requests.',
          },
        ];
      }
      const checks: ConversationStoreCheck[] = [
        status.state === 'current'
          ? { status: 'ok', title: `Postgres admin store: schema version ${status.current}.` }
          : {
              status: 'warn',
              title: `Postgres admin store: the schema is at version ${status.current}, newer than this version of @boldare/askdare-postgres knows (${status.latest}).`,
              fix: 'Upgrade @boldare/askdare-postgres to the version that migrated the database.',
            },
      ];
      try {
        const [row] = await queryRows<{ oldest: number | null }>(
          db(),
          `select least(
             (select min(at) from ${TURNS_TABLE}),
             (select min(at) from ${RATINGS_TABLE}),
             (select min(at) from ${TRANSCRIPTS_TABLE})
           )::float8 as oldest`,
        );
        const oldest = row?.oldest == null ? undefined : Number(row.oldest);
        if (oldest !== undefined) {
          // Core warns when records outlive admin.retentionDays; this only reports the age.
          const days = Math.floor((Date.now() - oldest) / DAY_MS);
          checks.push({
            status: 'ok',
            title: `Postgres admin store: the oldest record is ${days} days old.`,
          });
        }
      } catch (error) {
        checks.push({
          status: 'fail',
          title: `Postgres admin store: the records can't be read${errorCode(error)}.`,
          fix: 'Run `npx askdare-postgres migrate`, and check that the database user can read the askdare_admin_ tables.',
        });
      }
      return checks;
    },
  };
}
