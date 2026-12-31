import type { SchemaPart } from '../schema/migration';

/** One row per turn, keyed by its conversation and time, so a repeated write is a no-op. */
export const TURNS_TABLE = 'askdare_admin_turns';
/** One row per rated answer; a later rating of it replaces the row. */
export const RATINGS_TABLE = 'askdare_admin_ratings';
/** One row per turn's text, written only with `admin.transcripts: true`. */
export const TRANSCRIPTS_TABLE = 'askdare_admin_transcripts';
/**
 * One row per conversation with records, summed from them by every write, delete and sweep that
 * changes them, so the conversation list reads one table.
 */
export const SUMMARIES_TABLE = 'askdare_admin_conversations';
/** Daily turn counters per bot, prompt version, model and source. No conversation or visitor. */
export const TURN_DAYS_TABLE = 'askdare_admin_turn_days';
/** Daily counters per bot, prompt version and source: conversations, ratings, leads and handoffs. */
export const BOT_DAYS_TABLE = 'askdare_admin_bot_days';
/** The conversation list of one bot's prompt version (ADR-0039). */
export const SUMMARIES_VERSION_INDEX: string = `${SUMMARIES_TABLE}_bot_version_first_at`;
/** The list of live chats (ADR-0055): one row per conversation, and no message text. */
export const LIVE_CHATS_TABLE = 'askdare_admin_live_chats';
/** Marks that keep a late write of a removed chat out for an hour: hashes, never IDs. */
export const LIVE_MARKS_TABLE = 'askdare_admin_live_marks';
/** Who takes chats, by the pseudonym the console picks, and until when. */
export const LIVE_ATTENDS_TABLE = 'askdare_admin_live_attends';
/** Each bot's live chat settings as the console saved them (ADR-0057): configuration, not records. */
export const LIVE_SETTINGS_TABLE = 'askdare_admin_live_settings';

/**
 * The admin store's schema (ADR-0032). Text columns that queries sort or page on use the `C`
 * collation, so every database orders them alike, by code point, whatever its default collation.
 * Times are epoch milliseconds (`bigint`), as the port has them; days are UTC `date`s.
 *
 * No message content outside the transcripts table, and no lead values (ADR-0032, decision 6).
 * Handoffs are counted, except for the list of live chats (ADR-0055): which conversation waits, its
 * target and state, and the name of the colleague who answers. Released migrations are never
 * edited.
 */
export const ADMIN_PART: SchemaPart = {
  name: 'admin',
  migrations: [
    {
      version: 1,
      name: 'create the admin store',
      sql: `
create table ${TURNS_TABLE} (
  conversation_id     text collate "C" not null,
  at                  bigint not null,
  bot                 text collate "C" not null,
  visitor             text not null,
  source              text not null check (source in ('chat', 'console')),
  model               text collate "C" not null,
  input_tokens        bigint not null,
  cached_input_tokens bigint not null,
  cache_write_tokens  bigint not null,
  output_tokens       bigint not null,
  reasoning_tokens    bigint not null,
  -- The rest of the record: counters, names and outcomes, never content.
  detail              jsonb not null,
  primary key (conversation_id, at)
);
-- Retention sweeps the oldest records first.
create index ${TURNS_TABLE}_at on ${TURNS_TABLE} (at);

create table ${RATINGS_TABLE} (
  conversation_id  text collate "C" not null,
  item_id          text collate "C" not null,
  at               bigint not null,
  bot              text collate "C" not null,
  visitor          text not null,
  source           text not null check (source in ('chat', 'console')),
  rating           text not null check (rating in ('up', 'down')),
  comment          text,
  primary key (conversation_id, item_id)
);
-- The ratings list (newest first in a day range) and retention.
create index ${RATINGS_TABLE}_at on ${RATINGS_TABLE} (at);

create table ${TRANSCRIPTS_TABLE} (
  conversation_id  text collate "C" not null,
  at               bigint not null,
  -- '' for a turn without an item ID, so it can be part of the key.
  item_id          text collate "C" not null,
  bot              text collate "C" not null,
  visitor          text not null,
  source           text not null check (source in ('chat', 'console')),
  input            text not null,
  attachments      integer not null,
  answer           text,
  citations        jsonb not null,
  "check"          text,
  reason           text not null,
  primary key (conversation_id, at, item_id)
);
create index ${TRANSCRIPTS_TABLE}_at on ${TRANSCRIPTS_TABLE} (at);

create table ${SUMMARIES_TABLE} (
  conversation_id     text collate "C" primary key,
  -- The first record's: a conversation belongs to the bot, visitor, source and day it started on.
  bot                 text collate "C" not null,
  visitor             text not null,
  source              text not null check (source in ('chat', 'console')),
  first_at            bigint not null,
  last_at             bigint not null,
  turns               bigint not null,
  input_tokens        bigint not null,
  cached_input_tokens bigint not null,
  cache_write_tokens  bigint not null,
  output_tokens       bigint not null,
  reasoning_tokens    bigint not null,
  tokens              bigint generated always as (input_tokens + output_tokens) stored,
  up                  bigint not null,
  down                bigint not null,
  transcripts         bigint not null
);
-- The conversation list: the conversations started in a day range.
create index ${SUMMARIES_TABLE}_first_at on ${SUMMARIES_TABLE} (first_at);
-- Retention drops summaries whose records are all gone.
create index ${SUMMARIES_TABLE}_last_at on ${SUMMARIES_TABLE} (last_at);

create table ${TURN_DAYS_TABLE} (
  day                 date not null,
  bot                 text collate "C" not null,
  model               text collate "C" not null,
  source              text not null check (source in ('chat', 'console')),
  turns               bigint not null default 0,
  failed              bigint not null default 0,
  unanswered          bigint not null default 0,
  input_tokens        bigint not null default 0,
  cached_input_tokens bigint not null default 0,
  cache_write_tokens  bigint not null default 0,
  output_tokens       bigint not null default 0,
  reasoning_tokens    bigint not null default 0,
  primary key (day, bot, model, source)
);

create table ${BOT_DAYS_TABLE} (
  day                  date not null,
  bot                  text collate "C" not null,
  source               text not null check (source in ('chat', 'console')),
  conversations        bigint not null default 0,
  up                   bigint not null default 0,
  down                 bigint not null default 0,
  leads                bigint not null default 0,
  handoffs_sent        bigint not null default 0,
  handoffs_saved       bigint not null default 0,
  handoffs_unavailable bigint not null default 0,
  handoffs_failed      bigint not null default 0,
  handoffs_limited     bigint not null default 0,
  primary key (day, bot, source)
)`,
    },
    {
      version: 2,
      name: 'add prompt versions',
      // ADR-0039, decision 3. Every row written before 0.8 was answered by the bot's own
      // instructions, so it becomes `default`. A constant default makes `add column` a catalog
      // change, with no table rewrite. The day tables' keys are rebuilt, and the summaries (one
      // row per conversation within the retention) get an index: both block admin writes while
      // they build, which askdare makes after the response, so no answer waits.
      sql: `
alter table ${TURNS_TABLE} add column version text collate "C" not null default 'default';
alter table ${RATINGS_TABLE} add column version text collate "C" not null default 'default';
alter table ${TRANSCRIPTS_TABLE} add column version text collate "C" not null default 'default';
-- The version of the conversation's first turn.
alter table ${SUMMARIES_TABLE} add column version text collate "C" not null default 'default';

alter table ${TURN_DAYS_TABLE} add column version text collate "C" not null default 'default';
alter table ${TURN_DAYS_TABLE} drop constraint ${TURN_DAYS_TABLE}_pkey;
alter table ${TURN_DAYS_TABLE} add primary key (day, bot, version, model, source);

alter table ${BOT_DAYS_TABLE} add column version text collate "C" not null default 'default';
alter table ${BOT_DAYS_TABLE} drop constraint ${BOT_DAYS_TABLE}_pkey;
alter table ${BOT_DAYS_TABLE} add primary key (day, bot, version, source);

create index ${SUMMARIES_VERSION_INDEX}
  on ${SUMMARIES_TABLE} (bot, version, first_at)`,
    },
    {
      version: 3,
      name: 'add web search calls',
      // 0.9-w1. The daily rows count web searches, which the dashboard prices. Rows written before
      // ran none that were recorded, so they read as 0: with a constant default, `add column` is a
      // catalog change, with no table rewrite and no backfill. A turn's own count goes in its
      // `detail`, which needs no migration.
      sql: `
alter table ${TURN_DAYS_TABLE} add column web_search_calls bigint not null default 0`,
    },
    {
      version: 4,
      name: 'add provider costs',
      // ADR-0042, decision 6. The daily rows sum what the provider charged, and count the turns that
      // sum covers in full: the dashboard shows a row with others as "at least". Rows written before
      // have no sum, so they stay priced from the app's own prices, without a backfill. The turns that
      // broke off are counted too, for a row where no turn has a cost. A turn's own cost goes in its
      // `detail`.
      sql: `
alter table ${TURN_DAYS_TABLE} add column cost_usd double precision;
alter table ${TURN_DAYS_TABLE} add column cost_turns bigint not null default 0;
alter table ${TURN_DAYS_TABLE} add column cost_partial_turns bigint not null default 0`,
    },
    {
      version: 5,
      name: 'add live chats',
      // ADR-0055, decision 2. New tables only: no existing table changes, so records are still
      // written while it runs. Deleting a conversation and sweeping clear the list too, so both
      // need it.
      sql: `
create table ${LIVE_CHATS_TABLE} (
  conversation_id  text collate "C" primary key,
  target           text not null,
  bot              text collate "C" not null,
  state            text not null check (state in ('waiting', 'live', 'missed')),
  opened_at        bigint not null,
  activity_at      bigint not null,
  -- The colleague who answers: "by" is a keyword.
  by_name          text
);
-- One bot's list, and the missed chats beyond its cap.
create index ${LIVE_CHATS_TABLE}_bot_opened_at on ${LIVE_CHATS_TABLE} (bot, opened_at);
-- Retention sweeps entries without recent activity.
create index ${LIVE_CHATS_TABLE}_activity_at on ${LIVE_CHATS_TABLE} (activity_at);

create table ${LIVE_MARKS_TABLE} (
  hash        text collate "C" primary key,
  expires_at  bigint not null
);
create index ${LIVE_MARKS_TABLE}_expires_at on ${LIVE_MARKS_TABLE} (expires_at);

create table ${LIVE_ATTENDS_TABLE} (
  who       text collate "C" primary key,
  -- Null for every bot.
  bots      text[],
  until_at  bigint not null
);
create index ${LIVE_ATTENDS_TABLE}_until_at on ${LIVE_ATTENDS_TABLE} (until_at)`,
    },
    {
      version: 6,
      name: 'add fallback turns',
      // ADR-0047, decision 10. The daily rows count the turns that moved to a fallback model. Rows
      // written before had none, so they read as 0: with a constant default, `add column` is a
      // catalog change, with no table rewrite and no backfill. A turn's own flag goes in its
      // `detail`, which needs no migration.
      sql: `
alter table ${TURN_DAYS_TABLE} add column fallback_turns bigint not null default 0`,
    },
    {
      version: 7,
      name: 'add live chat settings',
      // ADR-0057, decision 3. A new table only: no existing table changes, so records are still
      // written while it runs. The fields are JSON in `text`, never `jsonb`, which would reorder
      // an object's keys, and a message's first language is its last fallback.
      sql: `
create table ${LIVE_SETTINGS_TABLE} (
  bot      text collate "C" primary key,
  version  bigint not null,
  fields   text not null
)`,
    },
  ],
};
