---
'@boldare/askdare': minor
---

An experimental port for model adapters. A package can run bots on a model provider of its own. It implements `ModelAdapter`, one model call that streams events, and passes it to `modelProvider()` from `@boldare/askdare`. The handle goes to `provider` in `createChatHandler`, for all bots or from a provider function.

```ts
import { modelProvider } from '@boldare/askdare';
import { createChatHandler } from '@boldare/askdare/next';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: modelProvider(myAdapter),
});
```

- **askdare keeps the turn.** Budgets, tool argument checks, approvals, handoff, forms, reply options, guardrails, citations, the order of stored items and the protocol stay in core. The adapter turns one call into its provider's request, and the answer into events and items to store.
- **What an adapter returns is checked.** Only text that was streamed is stored. Function calls run only when the answer stopped for them. Native items are kept only for the adapter's own provider. An empty answer is an error, and so is a call ID the conversation already has. Usage without tokens counts as unknown. Failures go through the adapter's `classify`, and their messages are never logged.
- **Refused at startup**, as on OpenRouter: no conversation store of your own, `knowledge.vectorStoreId`, `webSearch`, `moderation` and `voice` unless `services` names OpenAI for them, `limits.compactAt`, `eval.serviceTier`, attachments without `files` or on an adapter that reads no files, and model settings the adapter doesn't list. With a provider function, such a bot answers `bot_unavailable` when it first gets the adapter, except for the conversation store and `files`, which a provider function needs at startup anyway.
- **`modelAdapterContract`** from `@boldare/askdare/testing` runs an adapter through text, parallel calls, replay, every stop reason, a stream that breaks off, an abort and usage. The adapter's own fake API plays each scenario.
- `ModelProvider` is now also exported from `@boldare/askdare`, and stays in `@boldare/askdare/next`.
- **Experimental until 1.0.** A minor release may change the port, with a changeset.

Bots on OpenAI and OpenRouter send and behave exactly as before.
