---
'@boldare/askdare-anthropic': minor
'@boldare/askdare': minor
---

New package `@boldare/askdare-anthropic`: bots on Claude, straight from Anthropic's API with its official SDK (ADR-0047). Pass `anthropic()` as `provider` in `createChatHandler`, for every bot or from a provider function.

```ts
import { anthropic } from '@boldare/askdare-anthropic';
import { createChatHandler } from '@boldare/askdare/next';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: anthropic(), // ANTHROPIC_API_KEY, read on the first request
});
```

- **Options.** `apiKey`: a given key is the only one used, and an empty one answers `bot_unavailable`. `baseURL`: https, or http on this machine. `models`: `{ [id]: { replies: 'off' } }` turns reply options off for a model. Otherwise they are asked for before the answer.
- **What it sends.** Text and tools, prompt caching with a 5-minute lifetime, `model.reasoning.effort` as Claude's effort (`low` to `max`), and the end-user pseudonym OpenAI gets. Claude's reasoning goes back only where everything before it is unchanged. Instructions that change between turns cost the earlier reasoning and part of the cache, and outside production it warns once.
- **Output limit.** 4,096 tokens per call unless the bot sets `limits.maxOutputTokens`, and 1,024 on a turn's last step. Budgets reserve as much and settle on real usage.
- **A declined answer** ends with `content_filter`. None of its calls run, and later requests leave that turn out.
- **Errors.** A bad key, an unknown model, no credits or a spend limit answer `bot_unavailable`. A conversation too long for the model answers `error.conversationTooLong`. Rate limits, overload and server errors answer `upstream_error` with `Retry-After`.
- **Keys.** It reads `ANTHROPIC_API_KEY` only when no `apiKey` is given, and honours none of the SDK's other variables: not its base URL, custom headers, log level, tracing or other credentials. Only known headers go out, the key's last. Redirects aren't followed, and errors are logged without their message.
- **`askdare doctor`** checks the key and each bot's model with the free models endpoint. Then one free token count with a system message finds an account without credits and a model that refuses such messages.
- **Refused at startup:** no conversation store of your own, `knowledge.vectorStoreId`, `webSearch`, `moderation` and `voice` unless `services` names them, `attachments` without `files`, `limits.compactAt`, `eval.serviceTier`, `model.verbosity`, and an effort Claude doesn't take.
- **No charged cost.** Anthropic returns tokens, not a price. Set `prices`, with `cacheWrite`, in the admin dashboard.

In `@boldare/askdare`, for model adapters (experimental):

- `ModelCall.maxOutputTokens` is `undefined` when the bot sets no `limits.maxOutputTokens` and the call isn't a turn's last step. The adapter then sends `capabilities.defaultMaxOutputTokens`.
- `ModelCapabilities.reasoningEfforts` lists the values of `model.reasoning.effort` an adapter takes. A bot with another value is refused at startup.
- `modelAdapterContract` checks that an adapter answers a call without an output limit.

Bots on OpenAI and OpenRouter send and behave as before.
