# @boldare/askdare-admin

## 0.4.0

### Minor Changes

- 1b523db: `AdminModelPrice` has an optional `cacheWrite`: your price per million input tokens written to the prompt cache. Some models charge more for those than for other input. The dashboard's costs use it (by day, by bot and model, by prompt version and per conversation), and the "By bot and model" table shows the cache writes beside the cached input.
  
  Without `cacheWrite`, cache writes cost as much as other input, as before. A cost the model provider reports, such as OpenRouter's, still comes before your prices.
  
  ```ts
  adminDashboard({
    prices: { 'your-model-id': { input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 } },
  });
  ```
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

### Patch Changes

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

## 0.3.0

### Minor Changes

- d3543f4: The dashboard shows web search fees. Pass your price per 1,000 web search calls, from OpenAI's pricing page, beside the token prices:
  
  ```ts
  adminDashboard({
    prices: { 'your-model-id': { input: 1.25, cachedInput: 0.125, output: 10 } },
    toolPrices: { webSearch: { per1000Calls: 10 } },
  });
  ```
  
  Web search gets a tile of its own and a column by bot and model and in the Versions view, and the costs (the total, each day's and each version's) include its fee. Without `toolPrices`, the searches are counted, their fee shows "no price", and the costs stay as they were. It needs the admin store's web search counts: `@boldare/askdare`, `@boldare/askdare-postgres` (migration 3 of the admin part) and `@boldare/askdare-upstash` from this release. Turns recorded before have no count and read as none. New type: `AdminToolPrices`.
- 1db0ae9: The dashboard's transcripts say which answers are AI-generated, and name the model when only one answered for that bot and prompt version that day (ADR-0045). The admin store doesn't change.
- 7620fda: The dashboard's daily and version costs use what the model provider says it charged, before your `prices`. A sum that may miss a billed call, of a turn that was stopped, failed or tried again, shows as "at least". A model on OpenRouter then needs no price. These charges are in US dollars, so give your own prices in US dollars too if you use both. Rows without them, all of OpenAI's included, are priced as before.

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

## 0.2.0

### Minor Changes

- 5a6792c: The dashboard follows the console's roles (ADR-0034): it declares the least role of each handler, so a `viewer` gets the daily totals and a `reviewer` and above also the conversations, the 👎 answers and transcripts. A user limited to some bots sees only theirs, with totals summed over them and lists of one bot at a time. Use it with `@boldare/askdare` 0.8 or later, where core enforces the roles and gives the handlers a store view limited to the user's bots.
- 61e074f: The dashboard compares prompt versions (ADR-0039). Once you pick a bot, a **Version** filter narrows every view to one of its versions, and a new **Versions** view shows one row per version for the chosen days: new conversations, turns and failed turns, cost and cost per conversation, 👍 and 👎 with the 👎 share of rated answers, the unanswered share, the handoff rate, leads per 100 conversations and the first day the version answered. Every rate sits next to its n; there are no p-values or winner badges, and the docs' "Reading a comparison" shows how to check a difference. A `viewer` sees it, as the other daily totals. Use it with `@boldare/askdare` 0.8 or later.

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

## 0.1.1

### Patch Changes

- 848d825: The dashboard formats numbers, costs and dates in English, as its labels are, whatever the browser's language: a Polish browser no longer shows decimal commas next to English labels. Costs stay plain numbers in the app's own currency, and times stay in the reader's time zone.
- Updated dependencies [1af42e5]
- Updated dependencies [4cdf910]
  - @boldare/askdare@0.7.1

## 0.1.0

### Minor Changes

- e95c447: New package `@boldare/askdare-admin`: the admin dashboard (ADR-0032, stage 2), plugged into the admin console that `createChatHandler` serves. Pass `adminDashboard({ prices })` as the console's `dashboard`; after signing into the console, its owner sees cost per bot, day and model, ratings over time, new conversations, unanswered questions (a heuristic: answers without sources, withheld or failed), leads and handoffs per day with the resolution rate, the most expensive conversations, the 👎 answers with their comments, and a review of a conversation from its stored transcript.
  
  `prices` are your own, per million input, cached input and output tokens, by model ID; a model without one shows its tokens and "no price". The package holds no price table or model ID, no route, sign-in, hooks or storage of its own: core writes the records to the admin store, checks access and serves the dashboard. Conversations reach the browser as sealed references, never their IDs, and transcripts and comments are shown as text. Its browser app is inlined at build time (8.6 KB gzipped, within a 12 KB budget).

### Patch Changes

- 42b6465: The dashboard takes the admin console's look, light and dark, and its "Review" buttons open the console's own review, which renders answers as the chat does and shows where a handoff or a form happened.
- Updated dependencies [16d0e6a]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [c5b0d70]
- Updated dependencies [6a5145f]
- Updated dependencies [91c2e87]
- Updated dependencies [6a5145f]
  - @boldare/askdare@0.7.0
