# @boldare/askdare-postgres

## 0.5.0

### Minor Changes

- 6fd5c0e: `AdminStore` has an optional `liveChats` member: the list of live chats the admin console answers from (ADR-0055). An entry holds the bot, the conversation, the live channel's target, the state (`waiting`, `live` or `missed`), when the chat opened, its latest activity and the name of the colleague who answers. It holds no message text and no visitor's name. Only an app with `admin.console.live` writes to it.
  
  The new types are `AdminLiveChat` and `AdminLiveChats`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement them. `adminStoreContract` from `@boldare/askdare/testing` checks them for a store that has the member. A store of your own without it passes as before.
  
  Deleting a conversation removes its entry, and `sweep()` removes entries without activity within `admin.retentionDays`. A deleted conversation and a removed chat leave a mark for an hour, so a write that arrives late can't bring the chat back. A mark holds a hash, never the conversation's ID.
  
  **Postgres:** the admin part gets migration 5, which adds the tables of the list and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then deleting a conversation and `sweep()` fail, since both also clear the list, and `askdare doctor` reports the schema as behind. What else fails without this version's migrations is under `@boldare/askdare-postgres`.
  
  **Upstash:** no migration. The list lives under `<prefix>admin:`, and no key name holds a conversation ID.
- 020cdc3: `@boldare/askdare-anthropic` can let Anthropic try another model after a refusal (ADR-0047, decision 4). It is off by default and set per model:
  
  ```ts
  anthropic({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } })
  ```
  
  - When that model declines, Anthropic retries on the model it recommends, a beta of its API. Another model then answers. The visitor gets one answer, and a call the declining model began never runs. A refusal from the last model ends the turn as before.
  - Not every model has a fallback. `askdare doctor` checks the bot's model, and a model that refuses the option answers `bot_unavailable` with what to change.
  - Turning the option off later keeps stored conversations working.
  - Anthropic's API takes the option: its live tests passed. A real handover after a refusal hasn't run live.
  
  Every attempt counts in budgets and reports, at its own model's price. `ChatUsageReport` has an optional `usageByModel`: each model's tokens when more than one model ran in a turn. `model` is still the model that answered. `AdminTurnRecord` has the same field. A part without tokens adds no row, and `adminStoreContract` checks that. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` add each part to its model's daily row and count the turn once, so the dashboard prices each part at its model. `adminStoreContract` checks it. A store of your own fails that check until it handles the field, and until then counts the whole turn under `model`. The experimental `ModelEvent` `done` has an optional `attempts` for a call that a provider ran on more than one model.
- 6c60ba8: `createChatHandler` takes `fallback`, a function that names another model for a bot. When the bot's own model fails for a while, that model answers the rest of the turn (ADR-0047, decision 10). It is off unless set.
  
  ```ts
  const backup = openai({ apiKey: process.env.BACKUP_OPENAI_API_KEY });
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    fallback: ({ botId }) => (botId === 'support' ? { provider: backup, model: 'your-backup-model' } : undefined),
  });
  ```
  
  - **When.** The turn's first model call failed after the usual retries, and the bot's provider calls the failure temporary, such as a rate limit, a server error, an overload, a timeout or a lost connection. Nothing had reached the visitor and no tool had run. Never after a refusal, a blocked message, a spend limit or another setup error. Never in a turn that answers an approval card, in a compacted conversation, or for `askdare eval`. The console's playground falls back like the chat.
  - **For how long.** The rest of that turn. The next turn tries the bot's own model first.
  - **What it takes.** `{ provider, model }`: any provider that `provider` takes, and a model as `defineBot` takes it. The bot's own model settings don't carry over. The function gets `{ botId }` only, and returns `undefined` for a bot without a fallback.
  - **What it needs.** A conversation store that keeps items, and `files` for bots with attachments. `createChatHandler` throws otherwise.
  - **Checks.** The bot is checked on the fallback's provider, with the fallback's model, when it first gets it. `askdare doctor` checks it too, after a line that says where the conversation goes.
  - **When the fallback can't be had.** When the function fails or the bot fails its checks, the turn ends with the bot's own error. `onError` also gets `bot_unavailable` in askdare's words, never the function's error. When the fallback's own call fails, the turn ends with that error.
  - **Reports.** `onUsage` gets the model that answered, and `fallbackFrom: { model, provider }` names the bot's own. `onError` still gets the bot's own failure. The fallback's call reserves its own budget. A turn that moved has no `costUsd`, since the bot's failed call may have been billed.
  - **Privacy.** The conversation goes to the fallback's provider, which is a second company when it isn't the bot's own. The earlier reasoning stays behind, and the prompt cache starts empty.
  
  Admin store: `AdminTurnRecord` has `fallback?: true`, and `AdminDayRow` has `fallbackTurns?: number`, the turns that moved to a fallback model, on that model's row. A row without it reads as 0. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` count them. **A store of your own must count them too, or it fails `adminStoreContract`:** add each turn with `fallback` to `fallbackTurns` in the row of the model that answered. The dashboard of `@boldare/askdare-admin` shows them with the turns.
  
  **Postgres:** admin migration 6 adds `fallback_turns` to the daily turn table, with a default of 0. Run `npx askdare-postgres migrate` before you deploy. Until then this version can't write turns to the admin store or read the dashboard's days, though the chat goes on.
  
  **Upstash:** no migration.
  
  Bots without `fallback` behave as before.
- 4d63448: The admin console can keep each bot's live chat settings, so the people who answer change them without a deploy (ADR-0057). Off unless `admin.console.live.settings` is set. Without it, nothing changes and nothing more is read.
  
  - `settings: true`, or `{ role, fields }`. `role` is the least role that may change them, `'owner'` by default. Others who may answer read them. `fields` lists which of `enabled`, `answerIn`, `waitMinutes`, `idleMinutes`, `names` and `message` can be changed, all by default.
  - The code gives each value and the console an override. A saved value applies on every instance within 30 seconds, for new requests. An open chat keeps its place, and its timeouts follow the new values.
  - `enabled: false` treats a request as one made while nobody is available, and keeps a handoff form sent meanwhile as a message. Open chats go on. `message` replaces `handoff.unavailable.message`, for a bot that sets `handoff.unavailable`.
  - Every stored value is checked as the code's options are. One that no longer passes is ignored for the code's value, and `onError` hears the bot and the field. When the store can't be read, the last values read stay, or the code's before any. A chat never fails because of a setting.
  - A save checks the role, the bot's scope and `fields` on the server, and refuses to save over a change made since the read. `onAction` hears `{ action: 'settings', subject, bot, fields, at }`, with the fields' names and never their values. `ChatConsoleAction` is a union for this.
  - `askdare doctor` names the fields the console overrides for each bot, and warns about a stored value that no longer passes.
  - `AdminStore` has an optional `liveSettings` member with `get(bots)` and `put(bot, value, expectedVersion)`. New types: `AdminLiveSettings`, `AdminLiveSettingsRecord`, `AdminLiveSettingsChange` and `AdminLiveSettingsPut`, and from `@boldare/askdare/next`, `ChatHandlerAdminConsoleLiveSettingsOptions` and `ChatConsoleLiveSetting`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement it, and `adminStoreContract` checks it for a store that has it. `settings` with a store without it stops the route from loading.
  
  **Postgres:** the admin part gets migration 7, which adds the table `askdare_admin_live_settings` and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then the settings can't be read or saved, so the code's values apply, and `askdare doctor` reports the schema as behind.
  
  **Upstash:** no migration. The settings live in one hash under `<prefix>admin:`, keyed by bot, with no expiry.
- e87a8fa: Conversations can move from OpenAI's Conversations API into your own store and keep their visitors (ADR-0051).
  
  - `importOnReturn({ from, to, index })` from `@boldare/askdare/next` wraps your store. A returning visitor's conversation is copied from OpenAI the first time it is read, under its `conv_…` ID, so resume and rating handles issued before the move keep working. A visitor's delete, or a sweep through the handler, deletes the conversation at both places, also while a copy of it is being made. When OpenAI can't be reached, a delete fails and can be repeated, a sweep leaves the original and logs its ID, and a copy made during a delete can stay until a sweep.
  - `npx @boldare/askdare migrate conversations` copies conversations in bulk, from the admin store (`--from-admin-store`) or a list of IDs (`--ids`). Running it again resumes. It reads `ASKDARE_SOURCE_OPENAI_API_KEY` with `ASKDARE_SOURCE_OPENAI_BASE_URL`, else `OPENAI_API_KEY` with `OPENAI_BASE_URL`.
  - `--delete-source` deletes the original conversations at OpenAI once each copy is complete. An original whose copy changed in the last 5 minutes waits for a later run, unless this run made the copy. OpenAI keeps their messages: anyone with a key of that project and a message's ID can still read them. askdare can't erase them.
  - `ConversationStore` gets an optional `import(conversation)`, with the type `ImportedConversation`. The contract suite tests it when a store has it.
  - `openaiConversations({ apiKey, baseURL })` reads conversations from another OpenAI project or address. With both, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` stay with your own project.
  - `@boldare/askdare-postgres`: `postgresConversations()` implements `import` and lists imported conversations with `imported()`. Run `npx askdare-postgres migrate`: version 3 of the `conversations` schema adds a nullable `source_id` column and rewrites no rows. Until then the store works as before, and `doctor` reports the schema as behind.
  
  Reasoning and files don't move, and sources lose their links without `index`. Conversations nobody has the ID of stay at OpenAI. See Own your data.
- 8aa29ad: **Upgrading: run `npx askdare-postgres migrate` before you deploy this version,** also when you use none of what is new. It adds migrations 5 to 7 of `admin` and 3 of `conversations`. They only add tables and columns, so the version you run now keeps working while they run.
  
  With `postgresAdminStore()` on a schema that isn't migrated:
  
  - **Deleting a conversation and `sweep()` fail,** a visitor's own delete included, and the conversation stays until the delete is repeated (migration 5).
  - **Turns aren't recorded, and the dashboard can't be read** (migration 6). The chat itself goes on.
  - Live chat settings can't be read or saved in the console, so the code's values apply (migration 7).
  
  With `postgresConversations()`, only `import` and `imported()` need migration 3. `askdare doctor` reports a schema that is behind.

### Patch Changes

- 6abca99: The README's route is `app/api/chat/[...path]/route.ts`, as `init` writes it, with `maxDuration`.
- Updated dependencies [6fd5c0e]
- Updated dependencies [4772544]
- Updated dependencies [7b7207f]
- Updated dependencies [020cdc3]
- Updated dependencies [8fc1138]
- Updated dependencies [480e07e]
- Updated dependencies [3d5ec90]
- Updated dependencies [5d81d63]
- Updated dependencies [9a8c2a5]
- Updated dependencies [269ee4f]
- Updated dependencies [6abca99]
- Updated dependencies [6d69c26]
- Updated dependencies [69203ec]
- Updated dependencies [9ca1f1d]
- Updated dependencies [6c60ba8]
- Updated dependencies [9fb7455]
- Updated dependencies [a94c799]
- Updated dependencies [d8f32c1]
- Updated dependencies [33ba7e3]
- Updated dependencies [4d63448]
- Updated dependencies [d195059]
- Updated dependencies [2e9c49c]
- Updated dependencies [bf83ccf]
- Updated dependencies [e87a8fa]
- Updated dependencies [b924284]
- Updated dependencies [14e8bce]
- Updated dependencies [b8649a3]
- Updated dependencies [115c91d]
- Updated dependencies [4327897]
- Updated dependencies [54ffc92]
- Updated dependencies [b600f45]
- Updated dependencies [71eb8de]
- Updated dependencies [984fb01]
  - @boldare/askdare@0.10.0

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
