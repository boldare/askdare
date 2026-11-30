# @boldare/askdare-admin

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
