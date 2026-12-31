# Custom stores

askdare keeps four kinds of state outside the request, each behind a port you can implement:

- the [rate-limit store](#rate-limit-store) holds the counters behind rate limits and budgets;
- the [conversation store](#conversation-store) holds the conversations themselves;
- the [file store](#file-store) holds visitors' attachments in your own storage instead of OpenAI Files;
- the [turn event log](#turn-event-log) holds the events of answers being written, for a few minutes, so a visitor whose connection drops can resume one.

A bot's documents can sit behind a port too: the [knowledge index](#knowledge-index).

## Rate-limit store

Rate limits and budgets are counters, and the counters live in a store. The default store keeps them in the memory of each server process. That works for one instance. With more instances (Vercel, several Heroku dynos, autoscaling), each one counts on its own, so visitors get a multiple of every limit.

`@boldare/askdare-upstash` is the shared store that askdare ships. Write your own when you want the counters in a database you already run.

`RateLimitStore` and `CounterHit` are public API ([ADR-0006](adr/0006-support-matrix-and-versioning.md)). Import them as types from `@boldare/askdare`.

### The interface

```ts
interface RateLimitStore {
  hit(key: string, windowMs: number, amount: number): Promise<CounterHit>;
  readonly shared: boolean;
}

interface CounterHit {
  /** Counter value after the increment. */
  readonly count: number;
  /** Milliseconds until the window resets. */
  readonly resetMs: number;
}
```

### `hit(key, windowMs, amount)`

Each key is one counter with a fixed window. `hit` adds `amount` to the counter and returns the result.

| Situation | What `hit` does |
| --- | --- |
| No open window for `key` (a new key, or its window has ended) | Starts a new counter at `amount`, with a window that ends `windowMs` milliseconds from now. |
| An open window | Adds `amount`. The window keeps its end, whatever `windowMs` this call passes. |
| `amount` is `0` | Reads. Returns the count without changing it, `0` when no window is open. |
| `amount` is negative | Refunds: the count goes down by that much. Don't clamp it at zero. |

The result:

| Field | Meaning |
| --- | --- |
| `count` | The counter after this call's `amount` is added. askdare compares it with the limit. |
| `resetMs` | Milliseconds until the window ends: more than 0, and at most `windowMs` for a window that this call opened. askdare uses it for the `Retry-After` of a `rate_limited` answer, and waits at least one second. |

askdare uses refunds to give back a reservation. A turn reserves an estimate against each token budget. When the turn ends, askdare adds the difference between the real usage and the estimate, which is often negative. When a reservation would cross a budget, askdare refunds it from every budget it has already charged.

#### Rules

- **Atomic per key.** Concurrent calls for the same key must all count, and each must see its own result. askdare reserves budgets with `hit` and checks the returned count, so a lost update lets concurrent turns overshoot a budget. Use one atomic operation, such as Redis `INCRBY` or an SQL upsert with `RETURNING`.
- **Keys are independent.** askdare never needs a change across several keys at once.
- **Whole numbers.** Amounts are always integers. Token budgets reach millions, so store counts as 64-bit integers.
- **Opaque keys.** Don't parse keys: their format is internal and may change. Some are longer than 100 characters. Some contain client IP addresses, so treat the store as personal data and keep keys out of your logs.
- **Windows** range from one minute to 30 days. You can delete a counter once its window has ended.
- **Fail loudly.** If `hit` throws or rejects, the request fails with `internal_error` (status 500), and `onError` receives it. Never catch an error and return a zero count: that turns every limit off. The default store does the same when it runs out of room: it drops expired and short-lived counters first, and refuses requests rather than forget what a budget has spent.
- **One round trip.** Each message calls `hit` several times, mostly one after another. Keep each call to one request to your database.

### The `shared` flag

`shared` says whether every server instance sees the same counters. It doesn't change how limits are enforced. It only changes two warnings:

- When `shared` is `false` and `NODE_ENV` is `production`, `createChatHandler` logs a warning as the route loads: `[askdare] Rate limits are kept in memory, per instance. With more than one instance, use a shared store such as @boldare/askdare-upstash.`
- `npx @boldare/askdare doctor` warns that rate limits and budgets are kept per instance, unless the app runs in development.

With `limits: { requireSharedStore: true }`, `createChatHandler` throws instead, as the route loads, when the store's `shared` is `false` ([Handler limits](route-handler.md#handler-limits)). Turn it on in production when per-instance limits would be a bug, not a trade-off.

Set `shared: true` only when every instance reaches the same counters, such as a database they all connect to. A store that keeps counters inside the process is `shared: false`, even if you wrote it.

### Example: PostgreSQL

A sketch with the `pg` client. One table holds every counter:

```sql
CREATE TABLE askdare_counters (
  key      text        PRIMARY KEY,
  total    bigint      NOT NULL,
  reset_at timestamptz NOT NULL
);
```

One upsert per call opens, adds to or restarts a window. PostgreSQL locks the row for it, so concurrent calls for a key never lose an update:

```ts
// lib/postgres-store.ts
import type { CounterHit, RateLimitStore } from '@boldare/askdare';
import { Pool } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const HIT = `
  INSERT INTO askdare_counters AS c (key, total, reset_at)
  VALUES ($1, $2, now() + make_interval(secs => $3::float8 / 1000))
  ON CONFLICT (key) DO UPDATE SET
    total    = CASE WHEN c.reset_at > now() THEN c.total + EXCLUDED.total ELSE EXCLUDED.total END,
    reset_at = CASE WHEN c.reset_at > now() THEN c.reset_at ELSE EXCLUDED.reset_at END
  RETURNING total, ceil(extract(epoch FROM reset_at - now()) * 1000) AS reset_ms`;

export function postgresStore(): RateLimitStore {
  return {
    shared: true,
    async hit(key, windowMs, amount): Promise<CounterHit> {
      const { rows } = await pool.query<{ total: string; reset_ms: string }>(HIT, [
        key,
        amount,
        windowMs,
      ]);
      const row = rows[0];
      if (!row) throw new Error('postgresStore: the counter upsert returned no row.');
      return { count: Number(row.total), resetMs: Number(row.reset_ms) };
    },
  };
}
```

Expired rows do no harm: the next `hit` restarts them. To keep the table small, delete them from a scheduled job:

```sql
DELETE FROM askdare_counters WHERE reset_at < now();
```

### Plug it in

Pass the store to `createChatHandler` as `limits.store`:

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { bots } from '@/askdare.config';
import { postgresStore } from '@/lib/postgres-store';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  limits: { store: postgresStore() },
});
```

One store serves every bot of the handler. If several apps share one database, give each its own key prefix, as `upstashStore({ prefix })` does. [Configuration](route-handler.md#handler-limits) lists the other `limits` options.

### Test it

The built-in stores and `@boldare/askdare-upstash` pass one contract suite, `rateLimitStoreContract` from `@boldare/askdare/testing`. It takes your test runner's `describe`, `it` and `expect`, so it works with Vitest or Jest. It covers the first four cases below; write the others yourself:

| Case | Expected |
| --- | --- |
| Adds within a window | `hit(k, 60_000, 1)` returns a count of 1, then `hit(k, 60_000, 5)` returns 6. |
| Reads with `0` | After `hit(k, 60_000, 2)`, two calls of `hit(k, 60_000, 0)` both return 2. |
| Keeps keys apart | After `hit(c, 60_000, 3)`, `hit(d, 60_000, 1)` returns 1. |
| Reports the time left | A new window's `resetMs` is more than 0 and at most `windowMs`. |
| Refunds | After `hit(k, 60_000, 3)`, `hit(k, 60_000, -1)` returns 2. |
| Restarts after the window | Once the window has passed, the next `hit` starts again from its `amount`. |
| Never loses an update | 50 parallel calls of `hit(k, 60_000, 1)` return each count from 1 to 50 exactly once. |

With Vitest:

```ts
// lib/postgres-store.test.ts
import { randomUUID } from 'node:crypto';
import { rateLimitStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { postgresStore } from './postgres-store';

rateLimitStoreContract('postgresStore', () => postgresStore(), { describe, it, expect });

describe('postgresStore', () => {
  // A fresh prefix per run, so counters from earlier runs don't interfere.
  const run = randomUUID();
  const key = (id: string): string => `test:${run}:${id}`;

  it('refunds negative amounts', async () => {
    const store = postgresStore();
    await store.hit(key('f'), 60_000, 3);
    expect((await store.hit(key('f'), 60_000, -1)).count).toBe(2);
  });

  it('starts a new window once the old one has passed', async () => {
    const store = postgresStore();
    await store.hit(key('g'), 1_000, 3);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await store.hit(key('g'), 1_000, 1)).count).toBe(1);
  });

  it('never loses a concurrent update', async () => {
    const store = postgresStore();
    const hits = await Promise.all(
      Array.from({ length: 50 }, () => store.hit(key('h'), 60_000, 1)),
    );
    expect(hits.map((hit) => hit.count).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_, index) => index + 1),
    );
  });

  it('is shared across instances', () => {
    expect(postgresStore().shared).toBe(true);
  });
});
```

Run these tests against a real database. A mock can't show that concurrent updates are atomic.

### The reference implementation

`@boldare/askdare-upstash` stores the counters in Upstash Redis over HTTPS, so it works on Vercel and Heroku alike. Read it before you write your own.

```bash
npm install @boldare/askdare-upstash @upstash/redis
```

```ts
import { createChatHandler } from '@boldare/askdare/next';
import { upstashStore } from '@boldare/askdare-upstash';
import { bots } from '@/askdare.config';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  limits: { store: upstashStore() },
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `redis` | created from `url` and `token` | An existing `@upstash/redis` client. |
| `url` | `UPSTASH_REDIS_REST_URL`, else `KV_REST_API_URL` | The database's REST URL. |
| `token` | `UPSTASH_REDIS_REST_TOKEN`, else `KV_REST_API_TOKEN` | The database's REST token. |
| `prefix` | `'askdare:'` | Key prefix, to share one database between apps. |

How it meets the rules:

- Each `hit` runs one Lua script in one round trip. Redis runs a script atomically.
- The script adds `amount` with `INCRBY`, then reads the key's time to live with `PTTL`. Only a key without one gets `PEXPIRE` with `windowMs`. So an open window keeps its end, and a key that expired starts again.
- It returns the count and the time to live as `resetMs`.
- It reads the URL and token on first use, not at import, so `next build` doesn't need them. Without them, the first `hit` throws, and the request fails.
- `shared` is `true`.

## Conversation store

A conversation store keeps the conversations: who owns each one, and its items (messages, tool calls and their outputs). The default, `openaiConversations()`, keeps them at OpenAI in the [Conversations API](https://developers.openai.com/api/docs/guides/conversation-state), with no database of yours ([ADR-0003](adr/0003-conversation-state.md)). The port is described in [ADR-0024](adr/0024-conversation-store.md).

`ConversationStore`, its item types and `VersionConflictError` are exported from `@boldare/askdare`; `openaiConversations` from `@boldare/askdare/next`. Choose the store on the server, in `createChatHandler` ([Configuration](route-handler.md#createchathandler)):

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler, openaiConversations } from '@boldare/askdare/next';
import { bots } from '@/askdare.config';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: openaiConversations(), // the default
});
```

There are two kinds of store:

- A **provider store** keeps the conversation at the model provider, which records the model's items itself. `openaiConversations()` is one.
- An **item store** keeps every item itself, such as `memoryConversations()` (tests and local development) or your own database. Each turn reads the conversation, replays it to the model with `store: false`, and appends what it produces: the visitor's message before the first model call, then each model call's items together with the outputs of its calls in one `append`, so a crash never leaves a call without its output. Of two turns started on the same conversation at once, one gets a `VersionConflictError` from `append` and ends with "The previous answer in this conversation is still on its way." A handoff or form note the server appended during a turn isn't another turn: the turn reads the items after its last write with `page` (by their `seq`, up to the error's `actual`) and, when they are only such notes, appends again after them. OpenAI keeps no copy of the conversation, only its abuse-monitoring logs of requests and any attached files ([Privacy](privacy.md#with-your-own-conversation-store)); requests are larger but cost the same ([Costs](costs.md#long-conversations)).

### The interface

```ts
interface ConversationStore {
  readonly name: string;
  create(owner: ConversationOwner, signal?: AbortSignal): Promise<string>;
  info(id: string, signal?: AbortSignal): Promise<ConversationInfo | undefined>;
  context(
    id: string,
    options?: { maxItems?: number; model?: CompactionModel; signal?: AbortSignal },
  ): Promise<ConversationContext>;
  append(id: string, items: readonly StoredItem[], options?: { expect?: number; signal?: AbortSignal }): Promise<number>;
  page(id: string, options?: { before?: string; limit?: number; signal?: AbortSignal }): Promise<ConversationPage>;
  delete(id: string, signal?: AbortSignal): Promise<{ readonly fileIds: readonly string[] }>;
  sweep?(idleSince: number, limit: number): Promise<readonly { id: string; fileIds: readonly string[] }[]>;
  diagnose?(signal?: AbortSignal): Promise<readonly ConversationStoreCheck[]>;
  import?(conversation: ImportedConversation, signal?: AbortSignal): Promise<boolean>;
}
```

| Method | What it does |
| --- | --- |
| `create(owner)` | Creates an empty conversation for `{ botId, owner }` and returns its ID: letters, digits, `_` and `-`, at most 128 characters, such as a UUID. `owner` is `visitor:<id>` or `user:<hmac>` ([Signed-in visitors](identity.md)); store it as an opaque string. |
| `info(id)` | The conversation's `botId`, `owner`, times and `version`, or `undefined` when it doesn't exist. The server compares `botId` and `owner` with the visitor's resume token, and answers a mismatch exactly like a conversation that doesn't exist. |
| `context(id, { maxItems, model })` | What the next model call reads. An item store returns `{ kind: 'items', items, version }`: the latest `maxItems` items at most, cut forward to a visitor message so a turn is never split. With `model` (`{ provider, family }`), the items start at the latest compaction item of that provider and family instead, when it comes later: see below. |
| `append(id, items, { expect })` | Appends the items in order, all or none, and returns the new version: the number of items stored. With `expect`, it throws `VersionConflictError` unless the conversation is still at that version, so of two concurrent turns only one writes. An item ID that is already stored is refused. |
| `page(id, { before, limit })` | The newest `limit` items before `before`, oldest first, and a `before` for the next older page, absent at the start. `before` is opaque to the caller, at most 1,024 characters. The same `before` and `limit` must return the same items, and a `limit` up to 200 must be honoured: `POST /history` pages through a conversation by whole turns and reads a page again to continue inside it. Each item's `at` is the epoch milliseconds, a whole number, of the append that wrote it, or 0 when unknown. The console and the chat show it as the message's time. |
| `delete(id)` | Deletes the conversation and returns the file IDs from its visitor messages, so the server deletes the files too. Deleting an unknown conversation is not an error. |
| `sweep(idleSince, limit, signal?)` | Optional: deletes up to `limit` conversations with no append since `idleSince` (epoch milliseconds) and returns them with their file IDs, for retention. An aborted `signal` stops it before it deletes more. |
| `diagnose()` | Optional: checks for `askdare doctor`, such as a reachable database with the right schema. |
| `import(conversation)` | Optional: stores a whole conversation copied from OpenAI ([ADR-0051](adr/0051-migrate-conversations.md)), all or nothing, under its own ID and with its `botId`, `owner`, `createdAt` and `updatedAt`. Afterwards the version is the number of items, their `seq` runs from 1 and every `at` is 0. It resolves to `false`, and changes nothing, when the ID is already there. An item ID used twice throws and stores nothing. `importOnReturn` and `askdare migrate conversations` need it. |

**IDs a store receives through `import`** are OpenAI's, such as `conv_…`: letters, digits, `_` and `-`, at most 128 characters, starting with a letter or digit. Every other method must then accept that ID, and `info` and `sweep` return it as it was given. `postgresConversations()` keys the row by a UUID made from the ID's SHA-256 and keeps the ID beside it, so the lookups stay on the primary key.

Items are provider-neutral: `message` (with `text`, `page_context`, `file` and `refusal` parts), `call`, `call_output`, and `native` for provider state that only the same provider reads back, such as encrypted reasoning. A `native` item may also be a provider's own copy of an answer. It then lists the IDs of the items it repeats in `covers`, and is appended together with them. Store each item as given and return it unchanged: never rewrite a stored item, and never log its content. Keep item IDs as written, since `covers` refers to them.

A `native` item with `kind: 'compaction'` is a summary of everything before it, written after a turn when the bot sets `limits.compactAt` ([ADR-0029](adr/0029-compaction-for-item-stores.md)). `context()` starts there when `model` matches the item's `provider` and `family`: a store needs `kind`, `provider` and `family`, never `data`, to find it. `page()` returns it like any other item, and history leaves it out. A store that ignores `model` still works, since askdare cuts the window again, but it reads the whole conversation on every turn.

`context`, `append` and `page` throw for a conversation the store doesn't have; any error will do. When one of them fails, the server asks `info(id)` again, and if the conversation is gone (deleted in another tab, or swept during the turn), it answers the visitor as for an unknown conversation and the chat starts afresh. `VersionConflictError` is the one error the server reads by type.

### The compaction lookup

`context()` runs on every turn, and looks for the latest compaction item of the model each time, with or without `model`. Index that lookup, or it reads every item of a conversation that has no such item: most conversations, since compaction is opt-in and a bot that never sets `compactAt` never writes one. In a database, a partial index over compaction items only stays small, since a conversation has few of them.

`@boldare/askdare-postgres` does this in version 2 of its `conversations` schema, which `npx askdare-postgres migrate` adds:

```sql
create index askdare_conversation_items_compaction
  on askdare_conversation_items (conversation_id, (item->>'provider'), (item->>'family'), seq)
  where type = 'native' and item->>'kind' = 'compaction';
```

On a conversation of 5,000 items with no compaction item of the model, the lookup went from reading all 5,000 items (468 buffers, about 2 ms with everything cached) to two index pages. Until you migrate, the store works as before and `doctor` reports the schema as behind.

**On a live table.** `migrate` runs each step in a transaction, where `create index concurrently` isn't allowed, so it builds the index with a plain `create index`. Reads go on while it builds; appends to conversations wait until it ends, and a turn that waits too long fails with the usual error. The build reads the whole items table but writes only the compaction items: about 0.1 s for a million items (776 MB) on Postgres 17 with the table in memory, longer from disk. For most databases that is a short pause during a deployment.

For a table too large for that pause, build the index yourself first, with the same definition, then run `migrate`:

```sql
create index concurrently if not exists askdare_conversation_items_compaction
  on askdare_conversation_items (conversation_id, (item->>'provider'), (item->>'family'), seq)
  where type = 'native' and item->>'kind' = 'compaction';
```

`migrate` keeps an index of that name and only records the version. A concurrent build that failed leaves an invalid index behind; `migrate` drops it and builds it again. Don't run `migrate` while a concurrent build is still running: it waits up to 60 seconds for it, then fails and leaves the schema at version 1.

### Test it

`conversationStoreContract` from `@boldare/askdare/testing` is the suite `memoryConversations()` and `openaiConversations()` pass. Every conversation a test creates is deleted when it ends, also when it fails:

```ts
// lib/conversation-store.test.ts
import { conversationStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { myConversations } from './conversation-store';

conversationStoreContract('myConversations', () => myConversations(), { describe, it, expect });
```

| Option | Default | Meaning |
| --- | --- | --- |
| `kind` | `'items'` | `'provider'` for a store whose model provider keeps the items, which skips the version and replay cases. |
| `pagingItems`, `pageSize` | 250, 100 | The size of the paging test. |
| `files` | fake IDs | Two real file IDs, for a store that checks them. |
| `unknownId` | a random UUID | An ID the store never issued. |
| `timeoutMs` | the runner's | A per-test timeout for a store behind a network. |

When the store has `import`, the cases whose titles start with `import:` run too. They import conversations under IDs such as `conv_contract_<hex>` and check that the copy keeps its ID, owner, times and items, that a later `append` goes on after them, that a second import of the ID returns `false` and changes nothing, that two at once store one copy, that one with an item ID used twice stores nothing, that `delete` takes the original ID, and, with `sweep`, that an idle copy is swept and reported under its original ID. A store without `import` passes them without running them.

Run it against a real database: concurrent appends and sweeps can't be shown with a mock.

## File store

A file store keeps the images and PDFs visitors attach in your own storage, such as an S3 bucket, instead of [OpenAI Files](https://developers.openai.com/api/docs/guides/file-inputs). OpenAI Files keeps application state until deleted and isn't eligible for Zero Data Retention; with a file store and your own [conversation store](#conversation-store), every turn sends the files' bytes inline in the model request, and nothing stays at OpenAI ([ADR-0037](adr/0037-file-store.md)).

`FileStore`, `StoredFile`, `StoredFileInput`, `FileStoreCheck` and `memoryFiles` are exported from `@boldare/askdare`. `memoryFiles()` keeps files in the server's memory, per instance and lost on restart, for tests and local development; in production it warns.

Plug it in with the handler's `files` option, next to a conversation store that keeps items: `createChatHandler({ conversations, files: { store, retentionDays } })`. [Attachments](attachments.md#in-your-own-storage) says what changes for visitors and requests; `@boldare/askdare-s3`'s `s3Files()` is the store for AWS S3, Cloudflare R2 and MinIO.

askdare tells a conversation's files apart by their IDs: an OpenAI file's starts with `file-`, so a store's never may. Should a random ID start that way, askdare deletes the file and puts it again; an ID that breaks the port's rules (22 to 128 letters, digits, `_` and `-`) fails the upload. askdare checks the type of every file it reads back from its bytes, so a store can't change what the model is sent.

### The interface

```ts
import type { FileStore, FileStoreCheck, StoredFile, StoredFileInput } from '@boldare/askdare';

interface StoredFileInput { bytes: Uint8Array; mime: string; name: string }
interface StoredFile extends StoredFileInput { storedAt: Date }

interface FileStore {
  put(file: StoredFileInput, options?: { signal?: AbortSignal }): Promise<string>;
  get(id: string, options?: { signal?: AbortSignal }): Promise<StoredFile | undefined>;
  delete(ids: readonly string[], options?: { signal?: AbortSignal }): Promise<void>;
  sweep?(before: Date, limit: number, options?: { signal?: AbortSignal }): Promise<number>;
  diagnose?(options?: { signal?: AbortSignal }): Promise<readonly FileStoreCheck[]>;
}
```

| Method | What it must do |
| --- | --- |
| `put(file)` | Stores the file and returns a new ID that the store chooses: at least 128 random bits, as letters, digits, `_` and `-`, at most 128 characters, such as 16 random bytes in base64url. The ID, and any object key made from it, reveals no bot, visitor, conversation or file name. |
| `get(id)` | The file with its bytes exactly as stored, its `mime`, `name` and `storedAt`; `undefined` when it is gone: deleted, swept, expired by a bucket rule, or never stored. With the handler's `files` option, askdare will then send the model a short placeholder instead of the file, so a conversation whose file is gone keeps working. |
| `delete(ids)` | Deletes the files. An unknown ID is not an error, and deleting the same file twice is fine: deleting a conversation may race a retention sweep. |
| `sweep(before, limit)` | Optional: deletes up to `limit` files stored before `before`, for retention, and resolves to how many it deleted. An aborted `signal` stops it before it deletes more. |
| `diagnose()` | Optional: checks for `askdare doctor`, such as writing, reading and deleting one test file. Each check has a `status` (`ok`, `warn` or `fail`), a `title` and, for a problem, a `fix`. Never put a secret in them. |

There is no `list`, on purpose: nothing outside the store enumerates its files, and askdare never gives a store's URL to the browser. Keep the bucket private, with no public reads or listing; only `sweep` lists, inside the store. The client never sees or chooses a file ID: the attachment handle that carries it is encrypted for one bot and visitor, and later turns reach a file only through the stored conversation that references it.

Log nothing about a file but its ID, counts and error codes: never its name or bytes ([ADR-0004](adr/0004-threat-model.md)).

### Test it

`fileStoreContract` from `@boldare/askdare/testing` is the suite `memoryFiles()` passes. It checks the IDs' shape and randomness, that bytes, type and name come back exactly, that a deleted file answers `undefined`, that deleting is idempotent, `sweep` by age and limit, and that the store has no listing method. Every file a test stores is deleted when it ends, also when it fails:

```ts
// lib/file-store.test.ts
import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { myFiles } from './file-store';

fileStoreContract('myFiles', () => myFiles(), { describe, it, expect });
```

| Option | Default | Meaning |
| --- | --- | --- |
| `sweepGapMs` | 1,100 | The pause before and after the sweep test's cutoff. The default suits stores that keep times to the second, such as S3's `LastModified`. |
| `largeBytes` | 4 MB | The size of the large file in the round-trip test: askdare's default `attachments.maxBytes`. |
| `timeoutMs` | the runner's | A per-test timeout for a store behind a network. |

The sweep test deletes every file stored before its cutoff, so run the suite against a bucket or prefix of its own, never one with real files, and run its tests one at a time, not with `describe.concurrent`. A file whose `put` failed after storing it can't be deleted by the suite, since its ID never came back; a lifecycle rule on the test bucket clears such leftovers.

## Turn event log

While an answer streams, its protocol events also go to a turn log, numbered, so a client whose connection dropped can resume the answer with `POST /resume` ([ADR-0027](adr/0027-stream-resume.md), [Protocol](protocol.md#resuming-an-answer)). The default, `memoryTurnLog()`, keeps them in the server's memory; `upstashTurnLog()` from `@boldare/askdare-upstash` shares them between instances. `TurnEventLog`, `TurnEvent` and `memoryTurnLog` are exported from `@boldare/askdare`. Choose the log in `createChatHandler`, with `resume: { log }` ([Configuration](route-handler.md#resume)).

### The interface

```ts
import type { TurnEvent, TurnEventLog } from '@boldare/askdare';

interface TurnEventLog {
  append(turnId: string, events: readonly TurnEvent[], ttlMs: number, signal?: AbortSignal): Promise<void>;
  read(turnId: string, afterSeq: number, signal?: AbortSignal): Promise<readonly TurnEvent[] | undefined>;
  wait(
    turnId: string,
    afterSeq: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<readonly TurnEvent[] | undefined>;
  readonly shared: boolean;
}
```

| Method | What it must do |
| --- | --- |
| `append` | Adds a batch to the turn, starting it if it is new, and keeps the turn for `ttlMs` from now. The `seq` of each event must be greater than the turn's last one; otherwise throw and keep what the turn had. One call per batch: askdare batches every 100 ms or 20 events, and right away for the answer's end. |
| `read` | The turn's events with `seq` greater than `afterSeq`, in order; `[]` when there are none yet; `undefined` when the turn is unknown, expired, or lost events (a gap would corrupt the resumed answer). |
| `wait` | Like `read`, but when nothing comes after `afterSeq` yet, waits up to `timeoutMs` for an append and answers with what it brought; `[]` after the timeout or when `signal` aborts. Polling is fine, as `upstashTurnLog()` does every 150 ms. |
| `shared` | `true` when every server instance sees the same turns. |

The turn ID is an HMAC, never a conversation ID. The events hold answer text, so log nothing about them, not even in an error's message, and let them expire: askdare passes the bot's turn timeout plus one minute as `ttlMs` ([Privacy](privacy.md#turn-log)). `signal` may be ignored by `append` and `read`.

### Test it

`turnEventLogContract` from `@boldare/askdare/testing` is the suite `memoryTurnLog()` and `upstashTurnLog()` pass. Each test uses turns of its own with a short time to live, so what it writes soon expires:

```ts
// lib/turn-log.test.ts
import { turnEventLogContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';
import { myTurnLog } from './turn-log';

turnEventLogContract('myTurnLog', () => myTurnLog(), { describe, it, expect });
```

Its options go in the same object, next to `describe`, `it` and `expect`:

| Option | Default | Meaning |
| --- | --- | --- |
| `ttlMs` | 1,000 | The time to live in the expiry tests. |
| `elapse` | real time | Lets time pass for the log, for a log with a test clock. |

## Knowledge index

A knowledge index holds a bot's documents and answers the `search_knowledge` tool. `pgvectorIndex` from `@boldare/askdare-postgres` is the one askdare ships ([Knowledge base](knowledge-base.md#your-own-index)). To keep the documents elsewhere, implement `KnowledgeIndex` from `@boldare/askdare` (`sync`, `search`, `passage`, `clear` and `diagnose`) and run `knowledgeIndexContract` from `@boldare/askdare/testing` against it.

`revision()` is optional. It answers a string of at most 128 characters that changes whenever the synced content does (a document's hash, title or URL, a document added or removed, the embedder) and stays the same after a sync that changed nothing. Answer `undefined` when the index can't tell: never synced, or a sync failed midway. `askdare eval` uses it to skip [unchanged cases](eval.md#unchanged-cases); without it, every case of the bots on that index runs. The contract checks it when the index has it.
