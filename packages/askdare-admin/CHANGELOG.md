# @boldare/askdare-admin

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
