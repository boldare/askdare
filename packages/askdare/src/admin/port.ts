/**
 * The `AdminStore` port (ADR-0032, extending ADR-0016): where the admin console and the dashboard
 * read usage, ratings, transcripts and counts from. Core writes the records itself, from the values
 * it hands `onUsage`, `onFeedback` and `onTranscript`; deleting a conversation, or sweeping it,
 * deletes its records too. `memoryAdminStore()` keeps them in memory for tests, and add-ons such as
 * `@boldare/askdare-postgres` and `@boldare/askdare-upstash` in a database.
 *
 * Every query is fixed, and one over many conversations' records is bounded by a day range, a limit
 * or both, so a key-value store can answer it from aggregates kept at write time. Handoffs and leads
 * are counted, never stored (ADR-0032, decision 6): no lead values or handoff details reach this
 * port. The one exception is the list of live chats (`liveChats`, ADR-0055): which conversation waits
 * for a person, the colleague who answers and who is taking chats. It never holds message text. Its
 * `list` has a limit but no day range, and its `desk` counts one bot's open chats without a limit.
 * The store also keeps each bot's live chat settings as the console saved them (`liveSettings`,
 * ADR-0057): configuration, not records, with no visitor's data. Delete and sweep never touch them.
 */
import type { ConversationStoreCheck } from '../conversations/port';
import type { ErrorCode, MessageEndReason } from '../protocol/events';
import type { ChatTokenUsage } from '../server/usage-report';

/** Where a record came from: the chat, or the console's playground, which the dashboard leaves out. */
export type AdminSource = 'chat' | 'console';

/** Who and what a record belongs to. Every record has these, so delete and retention work alike. */
export interface AdminRecordKey {
  readonly bot: string;
  /**
   * The conversation store's ID. Kept on the server: the console's browser gets sealed references,
   * never this value (ADR-0032, decision 8).
   */
  readonly conversationId: string;
  /** The pseudonym `onUsage` reports (an HMAC of the user or visitor). Never a raw ID or an IP. */
  readonly visitor: string;
  /** Epoch milliseconds; the record's day (UTC) and its retention count from here. */
  readonly at: number;
  /** `console` for playground turns, so the dashboard can leave them out. */
  readonly source: AdminSource;
}

/** What output checks decided about an answer (ADR-0022), when the bot has them. */
export type AdminCheckOutcome = 'allowed' | 'replaced' | 'withheld';

/** One turn: counters only, never content. Written for every turn when a store is set. */
export interface AdminTurnRecord extends AdminRecordKey {
  /** The prompt version that answered (ADR-0039); `default` unless the bot names its own. */
  readonly version: string;
  readonly model: string;
  readonly durationMs: number;
  readonly outcome: 'completed' | 'stopped' | 'failed';
  readonly finishReason?: MessageEndReason | undefined;
  readonly errorCode?: ErrorCode | undefined;
  /** The turn's usage plus its compaction's and its checks', if any. */
  readonly usage: ChatTokenUsage;
  /**
   * Each model's part of `usage` when more than one model ran in the turn, a check's model
   * included: the split `onUsage` reports, with a compaction's usage in `model`'s part, and each
   * check's in the part of the model that checked, or in `model`'s when it would make a ninth
   * part. A valid split has 2 to 8 parts, each with a model name of 1 to 200 characters and whole
   * counts from 0, that sum to `usage` field by field. A store adds each part to that model's daily
   * row and counts the turn only in `model`'s row, which gets zeros when no part names it. A part
   * without tokens adds no row. It ignores any other split and counts all of `usage` under `model`,
   * as a store that doesn't know the field does.
   */
  readonly usageByModel?:
    | readonly { readonly model: string; readonly usage: ChatTokenUsage }[]
    | undefined;
  /**
   * Web searches the turn ran, as OpenAI bills them (ADR-0038), the count `onUsage` reports.
   * Absent when there were none, and in records written before 0.9: a store reads it as 0.
   */
  readonly webSearchCalls?: number | undefined;
  /**
   * The bot's own model failed for a while, and the turn moved to its fallback model (ADR-0047,
   * decision 10): `model` is the fallback's. Set only for such a turn. Records written before 0.10
   * don't have it.
   */
  readonly fallback?: true | undefined;
  /**
   * What the provider says it charged for the turn, in US dollars (ADR-0042); with `costPartial`,
   * the part of it that is known. Absent on OpenAI, and when no model call reported a charge. A
   * store treats anything but an amount from 0 to 1,000,000 as absent, before it writes.
   */
  readonly costUsd?: number | undefined;
  /**
   * The turn may have cost more than `costUsd`, or something without one: a model call that was
   * stopped, failed or tried again reported no charge, and may have been billed, or a check of the
   * answer used tokens, whose charge isn't in `costUsd`.
   */
  readonly costPartial?: true | undefined;
  readonly steps: number;
  /** Names and outcomes only, as `ChatToolCallReport` without timings. */
  readonly tools: readonly {
    readonly name: string;
    readonly outcome: 'ok' | 'error' | 'timeout';
  }[];
  /** Sources shown with the answer. */
  readonly citations: number;
  readonly check?: AdminCheckOutcome | undefined;
  /** The turn created the conversation; counted in `AdminBotDayRow.conversations`. */
  readonly newConversation: boolean;
  /**
   * The turn counts as an unanswered question (ADR-0032, decision 5), as core decides it: a
   * completed answer with no citations from a bot with knowledge, or a withheld or failed one.
   * Counted in `AdminDayRow.unanswered`. Core decides, so every store counts the same turns.
   */
  readonly unanswered: boolean;
}

/** One rating. A later rating of the same answer replaces it; `rating: null` removes it. */
export interface AdminRatingRecord extends AdminRecordKey {
  /**
   * The prompt version that wrote the rated answer (ADR-0039). Core always sets it; a record a
   * store returns without one, written before 0.8, reads as `default`.
   */
  readonly version?: string | undefined;
  /** The rated answer. A rating is keyed by its conversation and this ID. */
  readonly itemId: string;
  readonly rating: 'up' | 'down' | null;
  /** Up to 500 characters, the visitor's own words: personal data, never logged. */
  readonly comment?: string | undefined;
}

/** A stored rating: a removed one (`rating: null`) is never returned. */
export type AdminStoredRating = AdminRatingRecord & { readonly rating: 'up' | 'down' };

/** A source cited in a transcript. */
export interface AdminTranscriptCitation {
  readonly index: number;
  readonly title: string;
  readonly url?: string | undefined;
}

/** One turn's text: written only with `admin.transcripts: true`. */
export interface AdminTranscriptRecord extends AdminRecordKey {
  /**
   * The prompt version that answered (ADR-0039). Core always sets it; a record a store returns
   * without one, written before 0.8, reads as `default`.
   */
  readonly version?: string | undefined;
  readonly itemId?: string | undefined;
  readonly input: string;
  readonly attachments: number;
  readonly answer: string | undefined;
  readonly citations: readonly AdminTranscriptCitation[];
  readonly check?: AdminCheckOutcome | undefined;
  readonly reason: MessageEndReason;
}

/** ADR-0030's final states of a handoff; `requested` is never counted. */
export type AdminHandoffState = 'sent' | 'saved' | 'unavailable' | 'failed' | 'limited';

/**
 * A handoff or a lead, counted (ADR-0032, decision 6). No conversation, visitor, reason, contact
 * details or form values: only what a daily counter needs.
 */
export type AdminCountEvent =
  | {
      readonly kind: 'handoff';
      readonly bot: string;
      /** The conversation's prompt version (ADR-0039). */
      readonly version: string;
      readonly at: number;
      readonly source: AdminSource;
      readonly state: AdminHandoffState;
    }
  | {
      readonly kind: 'lead';
      readonly bot: string;
      /** The conversation's prompt version (ADR-0039). */
      readonly version: string;
      readonly at: number;
      readonly source: AdminSource;
    };

/** A day range in UTC, `from` and `to` as `YYYY-MM-DD`, both included, at most 400 days. */
export interface AdminRange {
  readonly from: string;
  readonly to: string;
  readonly bot?: string | undefined;
  /**
   * Only this prompt version's records (ADR-0039); a record without one counts as `default`. Names
   * are per bot, so it needs `bot`: a query with a version and no bot is refused.
   */
  readonly version?: string | undefined;
  /** Default `chat`: playground records are left out. */
  readonly source?: AdminSource | 'all' | undefined;
}

/** Daily totals per bot, prompt version and model, kept as counters at write time. */
export interface AdminDayRow {
  readonly day: string;
  readonly bot: string;
  /** The prompt version (ADR-0039); a row without one, kept before 0.8, reads as `default`. */
  readonly version?: string | undefined;
  readonly model: string;
  /**
   * The turns whose `AdminTurnRecord.model` this is. A row can hold tokens with no turn: a model's
   * part of turns that another model answered (`AdminTurnRecord.usageByModel`).
   */
  readonly turns: number;
  readonly failed: number;
  readonly unanswered: number;
  readonly usage: ChatTokenUsage;
  /**
   * The turns' web searches (`AdminTurnRecord.webSearchCalls`). Stores since 0.9 always set it;
   * absent, as from a store written before, it reads as 0.
   */
  readonly webSearchCalls?: number | undefined;
  /**
   * The turns that moved to a fallback model (`AdminTurnRecord.fallback`), on the row of that
   * model, failed ones included. Stores since 0.10 always set it. Absent, as from a store written
   * before, it reads as 0.
   */
  readonly fallbackTurns?: number | undefined;
  /**
   * The sum of the turns' `AdminTurnRecord.costUsd`. Absent when no turn has one, and from a store
   * that doesn't keep it. It is the row's whole cost unless `costUncoveredTurns` is set.
   */
  readonly costUsd?: number | undefined;
  /**
   * How many of the turns `costUsd` may miss a part of: those with `costPartial`, and those that
   * used tokens without a `costUsd`. Without `costUsd`, only those with `costPartial`: the others
   * say nothing, as on OpenAI. Set only when there are any.
   */
  readonly costUncoveredTurns?: number | undefined;
}

/** Handoffs per final state. */
export type AdminHandoffCounts = { readonly [State in AdminHandoffState]: number };

/**
 * Daily totals per bot and prompt version, for what has no model: conversations, ratings, leads and
 * handoffs.
 */
export interface AdminBotDayRow {
  readonly day: string;
  readonly bot: string;
  /** The prompt version (ADR-0039); a row without one, kept before 0.8, reads as `default`. */
  readonly version?: string | undefined;
  readonly conversations: number;
  readonly up: number;
  readonly down: number;
  readonly leads: number;
  readonly handoffs: AdminHandoffCounts;
}

/** What `days()` returns: rows ordered by day, then bot, then version, then model. */
export interface AdminDays {
  readonly turns: readonly AdminDayRow[];
  readonly bots: readonly AdminBotDayRow[];
}

/** One conversation in the dashboard's lists, summed over the records the store still has. */
export interface AdminConversationSummary {
  readonly conversationId: string;
  readonly bot: string;
  /**
   * The prompt version of the conversation's first turn (ADR-0039); one without, recorded before
   * 0.8, reads as `default`.
   */
  readonly version?: string | undefined;
  readonly visitor: string;
  readonly firstAt: number;
  readonly lastAt: number;
  readonly turns: number;
  readonly usage: ChatTokenUsage;
  readonly up: number;
  readonly down: number;
  /** The store has transcript records of the conversation. */
  readonly transcript: boolean;
}

/** A page of a list. */
export interface AdminPage<T> {
  readonly items: readonly T[];
  /** Opaque; pass it back for the next page. Absent on the last page. */
  readonly cursor?: string | undefined;
}

/**
 * The conversations started in the range (their first record's day), newest or most expensive
 * first.
 */
export interface AdminConversationQuery extends AdminRange {
  /**
   * `tokens`: most input plus output tokens first; `latest`: latest activity first. Ties go to the
   * latest activity, then to the conversation ID.
   */
  readonly order: 'tokens' | 'latest';
  /** `down`: only conversations with at least one 👎. */
  readonly rated?: 'down' | undefined;
  /** 1 to 100. */
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** The ratings given in the range, newest first. */
export interface AdminRatingQuery extends AdminRange {
  readonly rating?: 'up' | 'down' | undefined;
  /** 1 to 100. */
  readonly limit: number;
  readonly cursor?: string | undefined;
}

/** What `sweep()` deletes. */
export interface AdminSweepOptions {
  /** Epoch milliseconds: records written before it go. */
  readonly recordsBefore: number;
  /** `YYYY-MM-DD`: daily rows of days before it go. */
  readonly daysBefore: string;
  /** At most this many deletions per call, records and daily rows together. */
  readonly limit: number;
}

/**
 * What core passes with every record it writes: the app's retention, so a store never needs its own
 * setting for it.
 */
export interface AdminWriteOptions {
  /**
   * `admin.retentionDays` (1 to 400): core's `sweep()` deletes a record this many days after its
   * `at`. A store that also lets records expire on its own, as a backstop for when `sweep()` doesn't
   * run, must not expire one sooner than this. Core always passes it; a store called without it
   * keeps records at least 400 days, the longest retention core allows.
   */
  readonly retentionDays?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * A live chat on the admin console's list (ADR-0055). An index: the conversation's notes stay the
 * truth (ADR-0044). Times are whole epoch milliseconds.
 */
export interface AdminLiveChat {
  readonly bot: string;
  /** The conversation store's ID. Kept on the server, sealed before it reaches a browser. */
  readonly conversationId: string;
  /** The live channel's target: one per chat, such as a Slack thread. */
  readonly target: string;
  readonly state: 'waiting' | 'live' | 'missed';
  readonly openedAt: number;
  readonly activityAt: number;
  /** Who answers it: a name for the team's own list, never shown to the visitor from here. */
  readonly by?: string | undefined;
}

/**
 * The list of live chats (ADR-0055, decision 2): one entry per conversation, and no message text.
 * "Now" is the calling process's `Date.now()`. A mark refuses a late `put` for an hour: it holds a
 * hash of the conversation ID, or of the ID and the target, never either in clear. A refused `put`
 * resolves. Every method stops before it writes when its signal is aborted, and nothing it holds
 * is logged.
 */
export interface AdminLiveChats {
  /**
   * Writes the chat. With the same target as the stored entry, it merges: `state` only moves
   * forward, from `waiting` to `live` to `missed`, `activityAt` takes the later value, and `by`
   * takes the put's when it sets one and its `activityAt` is not older. `bot` and `openedAt` keep
   * their first values. With another target, it replaces the entry only when its `openedAt` is
   * later. A bot keeps at most 200 missed chats: a put that leaves more deletes the oldest by
   * `openedAt`, without a mark. Refused: a state other than the three, a time that isn't whole
   * non-negative epoch milliseconds, an empty `bot`, `conversationId` or `target`.
   */
  put(chat: AdminLiveChat, options?: AdminWriteOptions): Promise<void>;
  /**
   * Deletes the entry when its target is `target`, and marks the pair either way. Also refuses a
   * late `put` of the same chat for an hour. An unknown pair, or a second call, is not an error.
   */
  remove(conversationId: string, target: string, signal?: AbortSignal): Promise<void>;
  /**
   * Open chats first, the longest waiting at the top, then missed ones, the newest first. At most
   * 100. `bots` absent lists every bot, `[]` none. A limit outside 1 to 100 is refused.
   */
  list(
    query: { readonly bots?: readonly string[] | undefined; readonly limit: number },
    signal?: AbortSignal,
  ): Promise<readonly AdminLiveChat[]>;
  /**
   * Someone with a console open takes chats for these bots, or all, until `until`. Each `who`, a
   * pseudonym kept as given, has one attend, which a later call replaces. `[]` counts for no bot,
   * and an `until` that has passed ends it. Each `attend` and `sweep` deletes expired attends, and
   * a store may delete a batch per call and leave the rest to later ones. An `until` that isn't
   * finite is refused.
   */
  attend(
    who: string,
    bots: readonly string[] | undefined,
    until: number,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Asked before a chat opens: whether someone is there, and how many chats are open. `open` counts
   * the bot's `waiting` and `live` entries. `attended` is true while an attend holds for the bot or
   * for every bot.
   */
  desk(
    bot: string,
    signal?: AbortSignal,
  ): Promise<{ readonly attended: boolean; readonly open: number }>;
}

/** One field of a bot's live chat settings as the console saved it (ADR-0057). */
export interface AdminLiveSettingsChange {
  /** The console's value, as JSON. Absent after "Use the code's value". */
  readonly value?: unknown;
  /** Who changed it last: a colleague's name, as `AdminLiveChat.by`. Absent without one. */
  readonly by?: string | undefined;
  /** When, in whole epoch milliseconds. */
  readonly at: number;
}

/** A bot's live chat settings as the console saved them (ADR-0057). */
export interface AdminLiveSettingsRecord {
  readonly bot: string;
  /** 1 after the first write, then one more per write. */
  readonly version: number;
  /** By field name. Core checks every value it reads, so a store keeps them as given. */
  readonly fields: Readonly<Record<string, AdminLiveSettingsChange>>;
}

/**
 * What `AdminLiveSettings.put` came to: the record it wrote, or the stored one it left, which is
 * `undefined` for a bot never written.
 */
export type AdminLiveSettingsPut =
  | { readonly written: true; readonly record: AdminLiveSettingsRecord }
  | { readonly written: false; readonly record: AdminLiveSettingsRecord | undefined };

/**
 * Each bot's live chat settings (ADR-0057, decision 3): configuration, not records. Delete and
 * sweep never touch them, nothing expires them, and they hold no visitor's data. Values come back
 * as written, with an object's keys in the same order, since a message's first language is its
 * last fallback. Every method stops before it writes when its signal is aborted, and nothing it
 * holds is logged.
 */
export interface AdminLiveSettings {
  /**
   * The records of the bots asked, in any order, without bots never written. `[]` gives `[]`.
   * More than 100 bots is refused.
   */
  get(bots: readonly string[], signal?: AbortSignal): Promise<readonly AdminLiveSettingsRecord[]>;
  /**
   * One atomic compare-and-set. When the stored version is `expectedVersion` (0 for a bot never
   * written), it replaces the fields with `value` and stores `expectedVersion + 1`. Otherwise it
   * writes nothing and resolves to the stored record. Of two puts with the same expected version,
   * exactly one is written. Refused before anything is written: an empty `bot`, an
   * `expectedVersion` that isn't a whole number from 0, and a `value` that isn't a plain object of
   * entries, each with a whole non-negative `at`.
   */
  put(
    bot: string,
    value: AdminLiveSettingsRecord['fields'],
    expectedVersion: number,
    signal?: AbortSignal,
  ): Promise<AdminLiveSettingsPut>;
}

/**
 * Where admin records live (ADR-0032). Every method takes an optional `signal` (the record writes in
 * their `AdminWriteOptions`); an aborted one
 * stops it before it writes or deletes more. Implementations never log the values they write: a
 * failure is reported by error class and code only. A query outside its bounds (a malformed day, a
 * range over 400 days, a limit outside 1 to 100, a cursor the store didn't issue) is refused.
 */
export interface AdminStore {
  /** Stable name for logs and diagnostics, such as `memory` or `postgres`. */
  readonly name: string;

  /**
   * Writes a turn and adds it to its daily rows. A turn of the same conversation at the same `at`
   * that is already stored is not written or counted again.
   */
  recordTurn(record: AdminTurnRecord, options?: AdminWriteOptions): Promise<void>;
  /**
   * Writes a rating and adjusts the daily counters. A rating of the same conversation and
   * `itemId` replaces the stored one, never adds; `rating: null` removes it.
   */
  recordRating(record: AdminRatingRecord, options?: AdminWriteOptions): Promise<void>;
  /**
   * Writes a turn's transcript. One of the same conversation, `at` and `itemId` replaces the stored
   * one.
   */
  recordTranscript(record: AdminTranscriptRecord, options?: AdminWriteOptions): Promise<void>;
  /** Increments a daily counter of handoffs or leads; nothing else is kept. */
  count(event: AdminCountEvent, signal?: AbortSignal): Promise<void>;

  /** Daily rows of the range. */
  days(range: AdminRange, signal?: AbortSignal): Promise<AdminDays>;
  conversations(
    query: AdminConversationQuery,
    signal?: AbortSignal,
  ): Promise<AdminPage<AdminConversationSummary>>;
  ratings(query: AdminRatingQuery, signal?: AbortSignal): Promise<AdminPage<AdminStoredRating>>;
  /** The conversation's transcript records, oldest first; empty without them. */
  transcript(
    conversationId: string,
    signal?: AbortSignal,
  ): Promise<readonly AdminTranscriptRecord[]>;

  /**
   * Deletes every record of the conversation: turns, ratings, transcripts, its summary and its live
   * chat entry. It also marks the conversation for an hour, with or without an entry, so that
   * `liveChats.put` ignores it until then. Daily rows stay: they hold no conversation or visitor.
   * An unknown conversation is not an error, and calling it twice is fine.
   */
  deleteConversation(conversationId: string, signal?: AbortSignal): Promise<void>;
  /**
   * Retention: deletes up to `limit` records written before `recordsBefore`, live chat entries
   * whose `activityAt` is before it, expired marks and attends, and daily rows of days before
   * `daysBefore`. Resolves to how many it deleted. The caller calls again while that is `limit`.
   * An entry with later activity stays, even when its conversation's records all go.
   */
  sweep(options: AdminSweepOptions, signal?: AbortSignal): Promise<number>;

  /**
   * The store's own checks for `askdare doctor`, such as its schema or whether it can be reached.
   * Core checks the retention itself (records older than `admin.retentionDays` mean `sweep()`
   * isn't running), with a bounded `conversations()` query, so a store doesn't repeat it.
   */
  diagnose?(signal?: AbortSignal): Promise<readonly ConversationStoreCheck[]>;

  /** The list of live chats for the admin console (ADR-0055). */
  readonly liveChats?: AdminLiveChats | undefined;

  /** Each bot's live chat settings as the admin console saved them (ADR-0057). */
  readonly liveSettings?: AdminLiveSettings | undefined;
}
