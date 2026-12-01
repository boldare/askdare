---
"@boldare/askdare": minor
---

A bot can carry named versions of its instructions and split new conversations between them (ADR-0039):

```ts
export const support = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL,
  instructions: supportV1,
  version: 'v1',
  versions: { shorter: { instructions: supportShorter } },
  experiment: { name: 'shorter-answers', split: { v1: 90, shorter: 10 } },
});
```

- **`version`** names the bot's own instructions; it is `default` when absent. Change the text, change the name.
- **`versions`** maps other names to `{ instructions }`, a string or a function of the context, as `instructions`. A version replaces the instructions only; the model, tools, knowledge and everything else stay the bot's. At most 10 versions per bot, its own included.
- **`experiment`** gives each version a share of new conversations: whole numbers that add up to 100. A visitor lands in the same version in every new conversation (by the pseudonym `onUsage` reports), and a conversation keeps its version for life, across sign-in and later changes to the split. Renaming the experiment re-buckets everyone; removing it is the off switch.

`defineBot` checks the names (1-32 lowercase letters, digits or dashes, starting with a letter), that they are unique, and the split, so a bad one fails at startup. The visitor can neither choose nor see the version: it is sealed in the conversation's encrypted handles, and the protocol doesn't change.

Every report says which version answered: `version` on `ChatUsageReport`, `ChatTranscriptReport`, `ChatFeedbackReport`, `ChatHandoffReport` and `ChatLeadReport`. The admin store records it too: `version` on `AdminTurnRecord`, `AdminRatingRecord`, `AdminTranscriptRecord` and `AdminCountEvent`, daily rows keyed by it, the version of a conversation's first turn on `AdminConversationSummary`, and `AdminRange.version` to filter by it (with a `bot`, since names are per bot). A record or row without a version, from a store written before this release, reads as `default`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` group and filter by version. `adminStoreContract` in `@boldare/askdare/testing` checks all of it, so a store of your own shows what it lacks: the daily rows kept apart per version, the `version` filter and its refusal without a `bot`, a conversation having its first turn's version, and a record without a version reading as `default`.

A version removed from `versions` while conversations still use it answers them with the bot's own instructions, reports them under its name, and warns once per name. The admin console shows each version's instructions and share, its playground can run any version, and the review shows a conversation's version. `askdare doctor` lists each bot's versions and split and resolves every version's instructions. See the new prompt versions guide.
