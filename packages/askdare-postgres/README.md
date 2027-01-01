# @boldare/askdare-postgres

Keep [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare)'s data in your own Postgres.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-postgres)

[Own your data](https://askdare.vercel.app/docs/own-your-data) walks through moving a bot to this add-on, end to end, and what that changes for privacy and cost.

## Install

```bash
npm install @boldare/askdare-postgres
```

`pg` comes with it. Any hosted or own Postgres works, such as Neon, Supabase or Heroku Postgres; askdare is tested on Postgres 17. The knowledge index also needs the [pgvector](https://github.com/pgvector/pgvector) extension, which those hosts offer.

## Migrate

askdare keeps its schema in code and never changes the database while it serves requests. Create or upgrade the schema with `migrate`, once per deployment, before the new code goes live:

```bash
npx askdare-postgres migrate
```

It reads `DATABASE_URL` from the environment, or from `.env.local` and then `.env` in the current folder. Run it as a release step:

- **Vercel:** in the build command, such as `askdare-postgres migrate && next build`. Preview builds then migrate the database their own `DATABASE_URL` points to.
- **Heroku:** in the `Procfile`, `release: npx askdare-postgres migrate`.
- **Anywhere else:** from your deployment script, or once by hand.

Or call it from your own script:

```ts
import { migrate } from '@boldare/askdare-postgres';

const report = await migrate(); // DATABASE_URL; or migrate({ url }) or migrate({ pool })
console.log(report.applied);
```

The schema has parts that upgrade independently: `conversations` for the conversation store, `admin` for the admin store and `knowledge` for the knowledge index. `migrate` creates every part. A database without pgvector can't hold the `knowledge` part, so name the parts you use:

```bash
npx askdare-postgres migrate conversations admin
```

```ts
await migrate({ parts: ['conversations', 'admin'] });
```

`migrate` is idempotent: when the schema is up to date it changes nothing. Concurrent runs wait for each other. Each step runs in a transaction, so a failed one leaves the previous version in place. A database that a newer version of this package migrated makes it stop before changing anything.

**Upgrading from 0.4 (askdare 0.9):** run `migrate` before you deploy, also when you use none of what is new. The migrations of 0.10 only add tables and columns, so the version you run now keeps working while they run. Without them, `postgresAdminStore()` can't delete a conversation or `sweep()` (a visitor's own delete fails too), records no turns and can't read the dashboard. The chat itself goes on. The versions marked "askdare 0.10" below say which part needs which.

Version 2 of `admin` adds [prompt versions](https://askdare.vercel.app/docs/prompt-versions): a `version` column on every admin table, which the daily tables' keys include, and an index for one version's conversation list. Rows written before it read as `default`, the version that answered them, and none are lost. Adding the columns rewrites no table. Rebuilding the daily tables' keys and building the index block admin writes for a moment, which askdare makes after the response, so no answer waits.

Version 3 of `admin` (askdare 0.9) adds web search counts for the dashboard's fees: a `web_search_calls` column on the daily turn table, with a default of 0. It rewrites no table and needs no backfill: the days before read as no searches. Instances still on the previous version keep writing while it runs, and their turns count no searches.

Version 2 of `conversations` adds an index for the compaction lookup. Its build blocks appends to conversations for a moment; on a very large table, build it beforehand with `create index concurrently` ([custom stores](https://askdare.vercel.app/docs/custom-store#the-compaction-lookup)).

Version 3 of `conversations` (askdare 0.10) keeps the original ID of [imported conversations](#imported-conversations): a nullable `source_id` column on `askdare_conversations`, with no default, constraint or index. It rewrites no rows. Until it runs, the store serves everything it did before, and `doctor` reports the schema as behind. Only `import` and `imported()` need it, and they say to run `npx askdare-postgres migrate`.

Version 4 of `admin` (askdare 0.9) adds what the model provider says it charged: the columns `cost_usd`, empty until a turn reports a charge, `cost_turns`, the turns whose whole charge is in it, and `cost_partial_turns`, those that broke off and may have cost more, so the dashboard can say "at least". It rewrites no table and needs no backfill. Migrate before you deploy: until then, this version can't write admin records, though the chat itself goes on. Instances still on the previous version keep writing while it runs, and their turns count as not covered.

Version 5 of `admin` (askdare 0.10) adds the tables of the list of live chats for the admin console: `askdare_admin_live_chats`, `askdare_admin_live_marks` and `askdare_admin_live_attends`. They hold no message text. It changes no existing table. Run it before you deploy. Until then, deleting a conversation and `sweep()` fail, since both also clear the list, and `askdare doctor` reports the schema as behind.

Version 6 of `admin` (askdare 0.10) counts the turns that moved to a [fallback model](https://askdare.vercel.app/docs/providers#a-fallback-model): a `fallback_turns` column on the daily turn table, with a default of 0. It rewrites no table and needs no backfill: the days before read as no such turns. Migrate before you deploy: until then, this version can't write turns to the admin store or read the dashboard's days, though the chat itself goes on. Instances still on the previous version keep writing while it runs.

Version 7 of `admin` (askdare 0.10) adds the table of each bot's live chat settings from the admin console: `askdare_admin_live_settings`. It holds the values saved in the console and the name of the colleague who changed each field last, and no visitor's data. It changes no existing table. Run it before you deploy. Until then, the settings can't be read or saved, so the code's values apply, and `askdare doctor` reports the schema as behind.

Version 2 of `knowledge` (askdare 0.9) adds the index's revision for `askdare eval`: a `revision` column on `askdare_knowledge_indexes`, empty until each index's next sync. It rewrites no table ([Knowledge index](#knowledge-index)).

The database user that migrates needs the right to create tables, and for the `knowledge` part the right to create the `vector` extension (pgvector is a trusted extension, so a database owner may). The app's own user then only needs `select`, `insert`, `update` and `delete` on them.

## Conversations

`postgresConversations()` keeps every conversation in your database instead of at OpenAI. Turns then replay the stored items with `store: false`, so nothing of a conversation it created stays at OpenAI beyond its 30-day abuse monitoring of requests: zero-data-retention organisations can use askdare, and conversations stay in your database's region. OpenAI still processes every request, and attachments stay in OpenAI Files ([what stays at OpenAI](https://askdare.vercel.app/docs/own-your-data#what-stays-at-openai)).

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { postgresConversations } from '@boldare/askdare-postgres';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(), // DATABASE_URL; or { url } or { pool }
});
```

Run [`migrate`](#migrate) first: the store never creates or changes tables itself. It connects on first use, so a build without `DATABASE_URL` still works, and `askdare doctor` reports an unreachable database or a schema that needs `migrate`.

What it stores, in `askdare_conversations` and `askdare_conversation_items`:

- one row per conversation: its bot, its owner (`visitor:<id>` or `user:<key>`), when it was created and last written;
- one row per item, as `jsonb`: the visitor's messages (with the file IDs of their attachments), the answers with their citations, tool calls and their outputs, guardrail notes and the model's encrypted reasoning.

That is personal data: choose a retention period and [sweep](#retention) old conversations. Items are written once and never changed. A NUL character or a lone UTF-16 surrogate, which Postgres can't store, is kept as U+FFFD. The store logs nothing.

### Imported conversations

`import(conversation)` stores a conversation copied from OpenAI's Conversations API, whole or not at all, under its `conv_…` ID (ADR-0051). `importOnReturn()` from `@boldare/askdare/next` and `npx @boldare/askdare migrate conversations` call it ([Own your data](https://askdare.vercel.app/docs/own-your-data#bring-existing-conversations-along)).

- The row's UUID is made from the ID's SHA-256, as a version 8 UUID, so it never equals one `create()` made. The ID itself goes into `source_id`. Every method takes the original ID, and `info` and `sweep` return it.
- Its items keep their order and their IDs, with no time: OpenAI keeps none.
- `imported({ after, limit })` lists the original IDs of imported conversations, a page at a time, with `next` for the following page. `migrate conversations --delete-source` goes through it.

### Retention

`sweep(idleSince, limit)` deletes up to `limit` conversations with no new message since `idleSince` (epoch milliseconds) and returns their IDs with the files their visitors attached. An imported conversation is returned under its original ID, such as `conv_…`, and its retention counts from the `updatedAt` it was imported with. Idle time counts from the database's clock (each append's `now()`), so keep the app server's clock in sync with it when the retention is short. Sweepers on several instances never block each other or a turn in progress, and never delete the same conversation twice.

**Imported conversations' originals.** A direct `postgresConversations().sweep()`, as in the routes below, deletes the copies and leaves their originals at OpenAI. The handler's `sweep()` with `importOnReturn` deletes the originals too, and logs the ID of one it can't delete at OpenAI ([Own your data](https://askdare.vercel.app/docs/own-your-data#8-sweep-old-conversations)). Deleting an original at OpenAI doesn't erase its messages there ([Privacy](https://askdare.vercel.app/docs/privacy#what-deleting-does-at-openai)).

askdare can't schedule work, so call it from a cron route or a scheduled job, and delete the returned files as `DELETE /conversation` does. Attachments also expire at OpenAI 30 days after upload, so with a retention of 30 days or more they are already gone; for a shorter one, delete them. If you keep transcripts or ratings elsewhere (such as from `onTranscript`), delete them by the same conversation IDs.

**Vercel:** a cron route, protected by the `CRON_SECRET` Vercel sends as a bearer token.

```ts
// app/api/cron/sweep-conversations/route.ts
import { postgresConversations } from '@boldare/askdare-postgres';
import OpenAI from 'openai';

const RETENTION_DAYS = 30;
const BATCH = 100;
const conversations = postgresConversations();
const openai = new OpenAI();

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response(null, { status: 401 });
  }
  const idleSince = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let swept = 0;
  // A bounded number of batches per run; the next run continues.
  for (let batch = 0; batch < 20; batch += 1) {
    const deleted = await conversations.sweep(idleSince, BATCH);
    swept += deleted.length;
    const fileIds = deleted.flatMap((conversation) => conversation.fileIds);
    await Promise.allSettled(fileIds.map((fileId) => openai.files.delete(fileId)));
    if (deleted.length < BATCH) break;
  }
  return Response.json({ swept });
}
```

In `vercel.json`:

```json
{ "crons": [{ "path": "/api/cron/sweep-conversations", "schedule": "0 3 * * *" }] }
```

Add `openai` to your dependencies for the file deletion, and let the route through your `proxy.ts` if it has one.

**Heroku:** a script run daily by [Heroku Scheduler](https://devcenter.heroku.com/articles/scheduler), as `node scripts/sweep-conversations.mjs`. It ends its own pool, so the dyno exits as soon as it is done; add `pg` and `openai` to your dependencies for it.

```js
// scripts/sweep-conversations.mjs
import { postgresConversations } from '@boldare/askdare-postgres';
import OpenAI from 'openai';
import pg from 'pg';

const RETENTION_DAYS = 30;
const BATCH = 100;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const conversations = postgresConversations({ pool });
const openai = new OpenAI();

try {
  const idleSince = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  let swept = 0;
  for (;;) {
    const deleted = await conversations.sweep(idleSince, BATCH);
    swept += deleted.length;
    const fileIds = deleted.flatMap((conversation) => conversation.fileIds);
    await Promise.allSettled(fileIds.map((fileId) => openai.files.delete(fileId)));
    if (deleted.length < BATCH) break;
  }
  console.log(`Swept ${swept} conversations.`);
} finally {
  await pool.end();
}
```

## Admin store

`postgresAdminStore()` keeps what the admin console and its dashboard show (ADR-0032): token usage and web searches per turn, ratings with their comments, daily counters per bot, [prompt version](https://askdare.vercel.app/docs/prompt-versions) and model, and, with `admin.transcripts: true`, each turn's text. Handoffs and leads are only counted. It also keeps the list of live chats for the admin console, which holds no message text, and each bot's live chat settings from the console. On one `DATABASE_URL` it shares the pool of `postgresConversations()`.

```ts
import { postgresAdminStore, postgresConversations } from '@boldare/askdare-postgres';

export const { GET, POST, DELETE, sweep } = createChatHandler({
  bots: [bot],
  conversations: postgresConversations(),
  admin: { store: postgresAdminStore(), retentionDays: 30 }, // DATABASE_URL; or { url } or { pool }
});
```

askdare writes the records itself, deletes them with their conversation, and applies the retention when your cron route calls `sweep()`: records older than `retentionDays`, daily rows (which hold no conversation or visitor) after 400 days. `retentionDays` is set once, in `createChatHandler`; `askdare doctor` warns when records are older, which means `sweep()` isn't running.

Its tables start with `askdare_admin_`. Every dashboard query reads a bounded day range through an index; transcripts hold what visitors wrote, so treat the tables as personal data.

**Upgrading from 0.2** (askdare 0.7): run `migrate` once before the new code serves requests. It adds the prompt version to the admin tables, and everything recorded before reads as `default`, so filtering by version works on the old records too. Until the new code is live, the previous version's instances can't update the daily totals: their turns, new ratings and handoff and lead counts fail (each reaches `onError` and never fails a turn) and are lost, and a rating they remove is taken off every version's total for its day. Transcripts are kept. So migrate just before the deploy.

## Knowledge index

`pgvectorIndex` keeps a bot's knowledge in your database: documents, chunks and their embeddings. You choose the embedder, so you choose the key, the model and the vector size:

```ts
import { defineBot, openaiEmbedder } from '@boldare/askdare';
import { pgvectorIndex } from '@boldare/askdare-postgres';

export const knowledge = pgvectorIndex({
  embedder: openaiEmbedder({ model: '<embedding model>', dimensions: 1536 }),
  indexId: 'support', // default `default`
}); // DATABASE_URL; or { url } or { pool }

export const bot = defineBot({
  id: 'support',
  // …
  knowledge: { index: knowledge }, // the model searches it with the search_knowledge tool
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `embedder` | (required) | Turns chunks and questions into vectors. Its ID (provider, model and size) is stored with the index. |
| `indexId` | `default` | Which index this is. One database holds many bots' indexes, each under its own ID: letters, digits, `.`, `_`, `:` and `-`, at most 128 characters. Give every bot its own, such as the bot's ID: two bots on one ID share their documents. |
| `url`, `pool` | `DATABASE_URL` | As for `migrate`. One pool per connection string is shared with the conversation store. |

**Syncing.** `askdare kb sync` fills the index from your knowledge folder; the library never reads files at runtime. Pass the bot's index ID and the embedder's model and size; it reads `DATABASE_URL` and `OPENAI_API_KEY`:

```bash
npx @boldare/askdare kb sync knowledge --index support --embedding-model <embedding model> --dimensions 1536
```

A sync is incremental: an unchanged file is skipped, a changed file re-embeds only its changed chunks, and a renamed file re-embeds nothing. Each document is written in one transaction, so a search never sees half a document. Syncs of one index wait for each other. A different embedder (another model or size) makes the next sync embed everything again; until it has run, searches fail and `diagnose()` says to sync.

The first sync of an index creates the index's HNSW index (one per index, for its vector size), so it needs the user that owns the tables, the one that migrates. Later syncs only read and write rows.

**Searching.** Search is hybrid, as ADR-0025 decided: the nearest chunks by cosine distance and the best full-text matches (Postgres' language-neutral `simple` configuration) are fused by reciprocal rank, with the full text weighted 0.3. Full text catches exact terms such as header and product names that embeddings blur. Results come in the fused order, each with its score and its source ID (`k` and 12 hex characters of the chunk's hash), which stays the same across syncs and turns. `passage(sourceId)` resolves a cited ID with one indexed lookup.

Vectors of up to 2,000 dimensions are indexed as `vector`, up to 4,000 as `halfvec`. Larger ones are searched exactly, without an index.

**Diagnosing.** `diagnose()` reports `knowledge.reachable` (the database answers), `knowledge.pgvector` (the extension and its version), `knowledge.schema` (run `migrate` when it is behind), `knowledge.synced` (document and chunk counts) and `knowledge.embedder` (the index was built with the bot's embedder). It reports counts and versions, never document text.

**Revision.** `revision()` answers a hash of the embedder and each document's path, file hash, title and URL, written by the last statement of a sync that completed. A sync that changed nothing writes the same value, and one that fails midway leaves none until the next sync completes. `askdare eval` uses it to reuse the baseline's results of the bot's cases while the documents stay the same ([Unchanged cases](https://askdare.vercel.app/docs/eval#unchanged-cases)).

**Upgrading from 0.3** (askdare 0.8): knowledge migration 2 adds a `revision` column to `askdare_knowledge_indexes`. Run `migrate` before `askdare kb sync` with this version, and before deploying it: until then, a sync stops before it changes anything and says to migrate, and `revision()` fails, while search and citations keep working. An index's revision is unknown until its next sync, so `askdare eval` runs its bots' cases until then.

**Size.** About 6 KB per chunk at 1,536 dimensions: 10,000 chunks take about 60 MB.

## Connection options

| Option | Default | What it does |
| --- | --- | --- |
| `url` | `process.env.DATABASE_URL` | A connection string, such as `postgres://host:5432/db?sslmode=require`; the user and password go in the URL or in `PGUSER` and `PGPASSWORD`. |
| `pool` | a pool made from `url` | An existing `pg` `Pool`, or one with the same methods. askdare never ends a pool you pass. |

Tables are created without a schema name, so the connection's `search_path` decides where they go. Every table name starts with `askdare_`: the knowledge index uses `askdare_knowledge_indexes`, `askdare_knowledge_documents` and `askdare_knowledge_chunks`.

## Requirements

`@boldare/askdare` in the range of its peer dependency (each askdare release brings a matching add-on release), Postgres (tested on 17), and Node.js 22 or later.

## Contributing

The tests run against Postgres 17 with pgvector. Start it with the `docker-compose.yml` in this folder (port 54329) and set `ASKDARE_POSTGRES_TEST_URL`:

```bash
docker compose -f packages/askdare-postgres/docker-compose.yml up -d --wait
```

```bash
ASKDARE_POSTGRES_TEST_URL=postgres://askdare@127.0.0.1:54329/askdare pnpm test
```

Without the variable, the Postgres tests are skipped locally. In CI they always run.

## License

MIT © Boldare
