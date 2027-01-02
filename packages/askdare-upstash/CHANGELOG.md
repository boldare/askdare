# @boldare/askdare-upstash

## 0.6.0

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

### Patch Changes

- 69203ec: The guides explain live chat answered in the admin console (`admin.console.live`).
  
  - `docs/handoff.md` has a section "In the admin console": a setup in ten minutes, one table of the console's options with their defaults and ranges, where each bot's chats open with `answerIn`, how the team hears of a chat, when a person is offered, replying, failures, startup refusals and warnings, and joining a chat nobody asked for. It also has a table of `handoff.live`'s options, the report's `live`, and the live channel's optional `post`.
  - `docs/admin.md` has the Live view, a colleague's `name` in the sign-in token, sessions renewed up to `sessionHours`, a reviewer's replies, the list of live chats in the admin store, and each rule a store of your own follows, as a list.
  - `docs/costs.md` counts the console's polls and store reads per store. `docs/privacy.md` covers the list of live chats and colleagues' names. `THREAT_MODEL.md` has T60, and `llms.txt` and the agent skill mention `admin.console.live`.
  - The Upstash README names the keys of the list of live chats.
- 492b717: The README and the `pollMs` comment of `upstashTurnLog()` now say what a waiting reader costs. Upstash bills each check as three commands, not one, so a visitor resuming a running answer uses about 20 commands a second at the default interval. Nothing changes in the code.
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

## 0.5.0

### Minor Changes

- 7620fda: The admin store sums what the model provider says it charged by day, and counts the turns that sum may miss a part of. A count or charge that Redis can't add is left out before anything is written, instead of failing after the turn was stored. Days recorded before have none and stay priced from your own prices.
- d3543f4: `upstashAdminStore()` counts each turn's web searches in its daily rows, for the dashboard's web search fees. Nothing to migrate: days written before read as no searches.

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

## 0.4.0

### Minor Changes

- e0fd8a2: `upstashAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`, the lists through a per-version index beside the per-bot one.
  
  Nothing to run on upgrade. Daily totals recorded before read as the `default` version. The conversation and rating lists filter by version from the upgrade on: records from before show without a version filter.
  
  Not yet verified against a hosted Upstash database: this release is tested against Redis behind Upstash's REST proxy.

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

## 0.3.0

### Minor Changes

- 77f74aa: Adds `upstashAdminStore()`, the `AdminStore` (ADR-0032) for sites on Upstash Redis with no SQL database. Every dashboard query is answered from counters, sorted sets and summaries kept at write time, each write and read is one atomic script, and key names hold no conversation ID, visitor or content. Records are removed by the handlers' `sweep()` and, as a backstop, expire `admin.retentionDays` after a conversation's latest record (askdare passes it with every write; the store has no retention setting of its own); daily totals expire after 400 days. It passes `adminStoreContract`.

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

## 0.2.0

### Minor Changes

- c787d12: New `upstashTurnLog()`: keeps the events of answers being generated in Upstash Redis, so a visitor whose connection drops can resume the answer on any server instance, not only the one that wrote it (ADR-0027). Pass it as `createChatHandler({ resume: { log: upstashTurnLog() } })`; it returns the `TurnEventLog` port of `@boldare/askdare` 0.6 and passes its `turnEventLogContract`. It takes the same connection options as `upstashStore()` (`url`, `token`, `redis`, `prefix`) and `pollMs`, how often a waiting reader checks for new events (default 150 ms, since Upstash's REST API can't block on a stream).
  
  Each answer is a Redis stream that holds the answer's text and expires a few minutes after its last event; the add-on logs nothing about it. Mention the database in your privacy notice.

### Patch Changes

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

## 0.1.4

### Patch Changes

- c8ed689: Docs for 0.5: `privacy.md` covers the moderation calls to OpenAI and Cloudflare as a processor for the human check, `troubleshooting.md` covers guardrail blocks, the one-turn-at-a-time hold and a failing human check, `cli.md` lists doctor's note about the AI notice, `styling.md` lists the `announcement` part, and the package READMEs list what is new in 0.5 and `limits.requireSharedStore`.
- Updated dependencies [7f962ab]
- Updated dependencies [2be0e0a]
- Updated dependencies [8744972]
- Updated dependencies [b5f3c44]
- Updated dependencies [1b5c112]
- Updated dependencies [6aacbb8]
- Updated dependencies [5d745bf]
- Updated dependencies [1f19a17]
- Updated dependencies [08a1b01]
- Updated dependencies [0c0ccda]
- Updated dependencies [1b94b92]
- Updated dependencies [fe8f7d8]
- Updated dependencies [5aecb96]
- Updated dependencies [c8ed689]
- Updated dependencies [a190bcd]
- Updated dependencies [8fba8ee]
  - @boldare/askdare@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies [de9caf4]
- Updated dependencies [ca03828]
- Updated dependencies [82af455]
- Updated dependencies [1e30933]
- Updated dependencies [95fb6e2]
- Updated dependencies [e1fadd3]
- Updated dependencies [c994c50]
- Updated dependencies [3c7a2ca]
- Updated dependencies [4ff33c4]
  - @boldare/askdare@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [91e6826]
- Updated dependencies [d08bd22]
- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0

## 0.1.2-rc.0

### Patch Changes

- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0-rc.0

## 0.1.1

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [ac878e6]
- Updated dependencies [7c9fb36]
- Updated dependencies [66da550]
- Updated dependencies [c0c1a7f]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [d789913]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [9540d46]
- Updated dependencies [1c45e8a]
- Updated dependencies [8608d69]
- Updated dependencies [94a1e30]
- Updated dependencies [8d81c46]
- Updated dependencies [eb7b7aa]
  - @boldare/askdare@0.2.0

## 0.1.1-rc.0

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [7c9fb36]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [94a1e30]
  - @boldare/askdare@0.2.0-rc.0

## 0.1.0

### Minor Changes

- da333a2: First release: rate limits and budgets for `@boldare/askdare` shared across server instances, in Upstash Redis. Use it on Vercel or with several dynos: `limits: { store: upstashStore() }` in `createChatHandler`. It reads `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` and `KV_REST_API_TOKEN` from the Vercel Marketplace, and takes a key prefix to share one database between apps.

### Patch Changes

- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.
- Updated dependencies [da333a2]
- Updated dependencies [3bf0dd0]
- Updated dependencies [ef92f7a]
- Updated dependencies [13259d4]
- Updated dependencies [4b7512b]
- Updated dependencies [342a931]
- Updated dependencies [9d4a548]
- Updated dependencies [f25bb19]
- Updated dependencies [68d94e6]
- Updated dependencies [4b9cfed]
  - @boldare/askdare@0.1.0

## 0.1.0-rc.1

### Patch Changes

- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.
- Updated dependencies [f25bb19]
- Updated dependencies [68d94e6]
  - @boldare/askdare@0.1.0-rc.2

## 0.1.0-rc.0

### Minor Changes

- da333a2: First release: rate limits and budgets for `@boldare/askdare` shared across server instances, in Upstash Redis. Use it on Vercel or with several dynos: `limits: { store: upstashStore() }` in `createChatHandler`. It reads `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` and `KV_REST_API_TOKEN` from the Vercel Marketplace, and takes a key prefix to share one database between apps.

### Patch Changes

- Updated dependencies [da333a2]
- Updated dependencies [ef92f7a]
  - @boldare/askdare@0.1.0-rc.0
