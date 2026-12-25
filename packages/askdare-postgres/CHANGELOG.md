# @boldare/askdare-postgres

## 0.4.0

### Minor Changes

- 4b4a51f: `pgvectorIndex` implements `revision()`, so `askdare eval` can skip the cases of a bot whose knowledge hasn't changed. The knowledge part gets migration 2, which adds a `revision` column to `askdare_knowledge_indexes`. Run `npx askdare-postgres migrate` before `askdare kb sync` with this version and before deploying. Until an index is synced again, its revision is unknown and its bots' cases run.
- d3543f4: `postgresAdminStore()` counts each turn's web searches in its daily rows, for the dashboard's web search fees. The admin part gets migration 3, which adds a `web_search_calls` column with a default of 0 to the daily turn rows: no table rewrite and no backfill, and the days before read as no searches. Run `npx askdare-postgres migrate` (or `migrate()`) before deploying; `doctor` reports a schema that is behind.
- 7620fda: The admin store keeps what the model provider says it charged for each turn, and sums it by day, with the number of turns the sum may miss a part of. The admin part gets migration 4, which adds three columns to the daily turn rows, with no table rewrite and no backfill. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying:** until then this version can't write admin records; `doctor` reports a schema that is behind. Days recorded before have none and stay priced from your own prices.

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0

## 0.3.0

### Minor Changes

- 4371f43: `postgresAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): every turn, rating, transcript and handoff or lead count is stored with the version that answered, the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`.
  
  Run `npx askdare-postgres migrate` once before the new code serves requests: version 2 of the `admin` part adds a `version` column to the admin tables (the daily tables' keys include it) and an index for one version's conversations. Rows written before read as `default`, and none are lost. Until the new code is live, the previous version's instances can't update the daily totals: their turns, new ratings and handoff and lead counts fail (each reaches `onError` and never fails a turn) and are lost, and a rating they remove is taken off every version's total for its day. Transcripts are kept. So migrate just before the deploy.

### Patch Changes

- Updated dependencies [71ad627]
- Updated dependencies [5a6792c]
- Updated dependencies [932cd1c]
- Updated dependencies [325a0f5]
- Updated dependencies [98ac49f]
- Updated dependencies [a6ed242]
- Updated dependencies [92e1ae6]
- Updated dependencies [0c790cc]
- Updated dependencies [e872465]
- Updated dependencies [c305b56]
- Updated dependencies
- Updated dependencies [a147682]
- Updated dependencies [5ea7014]
- Updated dependencies [0abdf89]
- Updated dependencies [18e6611]
- Updated dependencies [6979228]
- Updated dependencies [e6eb63c]
  - @boldare/askdare@0.8.0

## 0.2.0

### Minor Changes

- 16440a3: `postgresAdminStore()` keeps the admin console's records in your Postgres (ADR-0032): usage per turn, ratings, transcripts and daily counters per bot and model, with indexes for every dashboard query. `migrate` adds its tables as a new `admin` schema part; run `npx askdare-postgres migrate` when you upgrade (a database without pgvector: `migrate conversations admin`). On one `DATABASE_URL` it shares the pool of `postgresConversations()`. It takes only the connection options: retention is `admin.retentionDays`, applied by the handlers' `sweep()`.

### Patch Changes

- Updated dependencies [16d0e6a]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [c5b0d70]
- Updated dependencies [6a5145f]
- Updated dependencies [91c2e87]
- Updated dependencies [6a5145f]
  - @boldare/askdare@0.7.0

## 0.1.1

### Patch Changes

- 09f6261: `migrate` adds a partial index on compaction items (conversations schema version 2), so `context()` finds a conversation's latest compaction item without reading all its items. Run `npx askdare-postgres migrate` when you upgrade: until then `doctor` reports the schema as behind, and the store keeps working without the index. The build blocks appends for about a tenth of a second per million items; on a very large table, build it beforehand with `create index concurrently` ([custom stores](https://askdare.vercel.app/docs/custom-store#the-compaction-lookup)).
- Updated dependencies [e2a87b5]
- Updated dependencies [31e982f]
- Updated dependencies [1a451cb]
- Updated dependencies [8913670]
  - @boldare/askdare@0.6.1

## 0.1.0

### Minor Changes

- 955a103: `pgvectorIndex({ embedder })` keeps a bot's knowledge in your own Postgres with pgvector (ADR-0025). It implements the `KnowledgeIndex` port of `@boldare/askdare`: `defineBot({ knowledge: { index } })` takes it, and `askdare kb sync` fills it.
  
  - **Search:** hybrid. Vector search (an HNSW index per knowledge index) and full text in the language-neutral `simple` configuration are fused by reciprocal rank, with the full-text ranking weighted 0.3. On the evaluation set of spike S8 it found the right document in the top 5 for 23 of 23 questions.
  - **Sync:** incremental. An unchanged file is skipped, a changed file re-embeds only the chunks that changed, and a renamed file re-embeds nothing. Each document is written in one transaction. A different embedder (another model or size) makes the next sync embed everything again.
  - **Many bots, one database:** every row carries its index ID (`indexId`, default `default`). Embedders of any size share the tables.
  - **`diagnose()`** reports whether the database answers (`knowledge.reachable`), the pgvector version (`knowledge.pgvector`), the schema (`knowledge.schema`), whether the index is synced (`knowledge.synced`) and whether its embedder matches (`knowledge.embedder`).
  
  `migrate()` now creates the `knowledge` part of the schema: the `vector` extension and three tables named `askdare_knowledge_*`. On a database without pgvector, migrate only the parts you use: `migrate({ parts: ['conversations'] })` or `npx askdare-postgres migrate conversations`. The first `kb sync` of an index creates its HNSW index, so it needs the database user that owns the tables, the one that migrates.
- 8ea590b: New: `postgresConversations()`, a conversation store that keeps conversations in your own Postgres. Pass it to `createChatHandler({ conversations })`; turns then replay the stored history with `store: false`, so OpenAI keeps no copy of the conversation (only its abuse-monitoring logs of requests, which Zero Data Retention turns off; attached files are still uploaded to OpenAI). See [Own your data: what stays at OpenAI](https://github.com/boldare/askdare/blob/main/docs/own-your-data.md#what-stays-at-openai). It reads `DATABASE_URL` (or takes `url` or `pool`), connects on first use, and passes the same contract suite as the built-in stores.
  
  - Run `npx askdare-postgres migrate` before deploying: it now creates the `askdare_conversations` and `askdare_conversation_items` tables. The store never changes the schema itself, and `askdare doctor` reports when it needs `migrate`.
  - `sweep(idleSince, limit, signal?)` deletes conversations idle since a time and returns their IDs and attached file IDs, for a retention period you choose. Call it from a cron route (Vercel) or a scheduled job (Heroku); the README shows both.
- 03a1d37: New add-on, `@boldare/askdare-postgres`, for keeping askdare's data in your own Postgres. `migrate()` and the `askdare-postgres migrate` command create or upgrade its schema from `DATABASE_URL` (or a `url` or `pool` you pass), idempotently and never at request time. It holds a conversation store (`postgresConversations`) and a pgvector knowledge index (`pgvectorIndex`). See [Own your data](https://github.com/boldare/askdare/blob/main/docs/own-your-data.md).

### Patch Changes

- 5a837ba: `limits.compactAt` compacts long conversations kept in your own store, such as `@boldare/askdare-postgres` (ADR-0029). It is off unless you set it, between 20,000 and 272,000 tokens.
  
  - Once a turn's last model call reads that many input tokens, askdare sends OpenAI one request after the turn, in the background, and stores the encrypted summary it returns with the conversation. The next turns replay from the summary instead of from the start, so they cost less and use less of the token budgets. In spike S9, 50 turns cost 27–56 % less, and three to four times fewer budget tokens.
  - The visitor never waits for it. It reads the prompt cache the turn just wrote, is charged to the same budgets, and reaches `onUsage` as its own `compaction` entry (new type `ChatCompactionReport` in `@boldare/askdare/next`).
  - Nothing stored is changed or removed: history, paging and deletion work as before. A visitor who writes again while it runs drops it, and a later turn tries again. When the summaries leave too large a floor, a conversation stops compacting.
  - `openaiConversations()`, the default, never compacts. `createChatHandler` warns at startup when a bot sets `compactAt` with it.
  - The `ConversationStore` port gains `kind: 'compaction'` on `native` items and a `model` option on `context()`, where the replay window starts at the latest compaction item (new type `CompactionModel`). `conversationStoreContract` tests it. A custom store that ignores the option still works, but reads the whole conversation on every turn.
  - `@boldare/askdare-postgres`: `context()` starts at the latest compaction item, found in SQL. No migration.
  
  See [Configuration](https://github.com/boldare/askdare/blob/main/docs/configuration.md#compaction), [Costs](https://github.com/boldare/askdare/blob/main/docs/costs.md#long-conversations-and-compaction) and [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#with-your-own-conversation-store).
- e903330: A bot can answer from its own knowledge index (ADR-0025): `defineBot({ knowledge: { index, maxResults? } })`, next to `knowledge: { vectorStoreId }`. A bot has one or the other; bots with a vector store work as before.
  
  - **The `search_knowledge` tool.** With an index, the model searches it through a built-in, strict function tool with one argument, the query, within the bot's step limit. The name is reserved: `defineBot` refuses a tool called `search_knowledge`. The widget shows "Searching…" while it runs, as for file search.
  - **Citations look the same as file search's.** Results reach the model with source IDs, and the model cites them as `[k0123456789ab]`. While the answer streams, askdare rewrites them into the usual `[n]` markers and `citation` events, with the document's title and http(s) link only. IDs are stable across turns, so a passage found in an earlier turn is looked up in the index and still cites. Made-up or removed IDs are dropped and counted in a warning, never logged with text. No protocol change.
  - **Untrusted results.** Search results always reach the model inside the untrusted wrapper (ADR-0019), whatever `toolResults` says, and the retrieval rule joins the instructions.
  - **History.** Item stores keep the citations with the answer's text, so a reload shows the same markers. With `openaiConversations()`, history looks the stored markers up in the index.
  - **`askdare doctor`** reports the index's checks: the database, pgvector, whether it is synced, and whether its embedder matches the bot's.
  
  New exports:
  
  - `@boldare/askdare`: `openaiEmbedder` (with `OpenAIEmbedderOptions`); the knowledge port types `KnowledgeIndex`, `Embedder`, `Embeddings`, `KnowledgeDocument`, `KnowledgeChunk`, `Passage`, `SyncReport`, `SearchOptions`, `KnowledgeCallOptions` and `KnowledgeCheck`; and, for index adapters, `checkKnowledgeDocuments` and `embeddingInput`. `KnowledgeConfig` is now a union of the two shapes.
  - `@boldare/askdare/testing`: `knowledgeIndexContract(name, open, { describe, it, expect, dimensions? })`, with `OpenKnowledgeIndex` and `KnowledgeIndexContractOptions`, and the fixtures `fakeEmbedder` and `knowledgeDocument`. `ContractExpect` now also needs `toHaveLength` and `toBeGreaterThan`, which Vitest's and Jest's `expect` have.
  
  `@boldare/askdare-postgres` imports the port and the adapter helpers from `@boldare/askdare` instead of bundling copies, so it needs the `@boldare/askdare` version that exports them.
- Updated dependencies [6580516]
- Updated dependencies [5a837ba]
- Updated dependencies [c8e4269]
- Updated dependencies [225577a]
- Updated dependencies [87c0d04]
- Updated dependencies [e2386f1]
- Updated dependencies [64af8bb]
- Updated dependencies [ff7c762]
- Updated dependencies [e903330]
- Updated dependencies [1107680]
- Updated dependencies [94ed842]
  - @boldare/askdare@0.6.0
