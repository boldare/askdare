# @boldare/askdare-anthropic

## 0.1.0

### Minor Changes

- 4772544: New package `@boldare/askdare-anthropic`: bots on Claude, straight from Anthropic's API with its official SDK (ADR-0047). Pass `anthropic()` as `provider` in `createChatHandler`, for every bot or from a provider function.
  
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
- 7b7207f: `@boldare/askdare-anthropic` now takes attachments, answers from your own knowledge index and grades eval runs (ADR-0047, decision 4).
  
  - **Attachments.** With `files` in `createChatHandler`, a bot on Claude takes images (PNG, JPEG, WebP and GIF) and PDFs. Every turn sends their bytes inline from your file store, never to Anthropic's Files API. Without `files`, `attachments` is still refused at startup. A file Claude can't read answers "This message cannot be processed.", and later turns leave that message out.
  - **Knowledge.** `knowledge.index` works as on OpenAI. Claude searches your index and cites with askdare's own markers, which survive a reload and a change of provider. `knowledge.vectorStoreId` stays refused.
  - **The eval grader.** `anthropic({ models: { [id]: { structuredOutputs: true } } })` lets that model grade eval runs with Claude's structured outputs. `eval.grader` on a model without it is refused at startup, as on OpenRouter.
  
  ```ts
  provider: anthropic({ models: { 'claude-sonnet-5-6': { structuredOutputs: true } } }),
  eval: { grader: { model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } } } },
  ```
  
  In `@boldare/askdare`, for model adapters (experimental):
  
  - `capabilities.model(id)` may return `structuredOutputs: true`. Such a model may be `eval.grader`. askdare sends it one call with `outputSchema`, no tools and the grader's prompt, and reads the verdicts from its answer. `eval.grader` on a model without it is refused at startup, or answers `bot_unavailable` when a provider function first returns the adapter. Before, every adapter refused graded cases.
  - `ModelCall.outputSchema` is set on that call. When the provider says the answer broke the schema, end with a `done` without a message. The case is then reported as not graded.
  
  Bots on OpenAI and OpenRouter send and behave as before.
- 020cdc3: `@boldare/askdare-anthropic` can let Anthropic try another model after a refusal (ADR-0047, decision 4). It is off by default and set per model:
  
  ```ts
  anthropic({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } })
  ```
  
  - When that model declines, Anthropic retries on the model it recommends, a beta of its API. Another model then answers. The visitor gets one answer, and a call the declining model began never runs. A refusal from the last model ends the turn as before.
  - Not every model has a fallback. `askdare doctor` checks the bot's model, and a model that refuses the option answers `bot_unavailable` with what to change.
  - Turning the option off later keeps stored conversations working.
  - Anthropic's API takes the option: its live tests passed. A real handover after a refusal hasn't run live.
  
  Every attempt counts in budgets and reports, at its own model's price. `ChatUsageReport` has an optional `usageByModel`: each model's tokens when more than one model ran in a turn. `model` is still the model that answered. `AdminTurnRecord` has the same field. A part without tokens adds no row, and `adminStoreContract` checks that. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` add each part to its model's daily row and count the turn once, so the dashboard prices each part at its model. `adminStoreContract` checks it. A store of your own fails that check until it handles the field, and until then counts the whole turn under `model`. The experimental `ModelEvent` `done` has an optional `attempts` for a call that a provider ran on more than one model.
- 54ffc92: Budgets reserve what a model call can really write. Before each call, askdare holds an estimate against `dailyTokens`, `dailyTokensPerIp` and `globalDailyTokens`. Its output part is now the bot's `limits.maxOutputTokens` when the bot sets it, and otherwise the default of the bot's provider. Step `limits.maxSteps`, always a turn's last, still holds `limits.maxOutputTokens`, 1,024 unless the bot sets it.
  
  - **On Claude** through `@boldare/askdare-anthropic`, a bot without a limit of its own now holds 4,096 output tokens for each call before step `limits.maxSteps`, as much as the call may write. It held 1,024 before, so parallel turns could pass a daily budget further than on OpenAI.
  - **With a provider function**, each bot holds its own provider's default.
  - **With `fallback`**, the fallback's call holds what the fallback's model can write. When that is more than the bot's own model writes, the call already held for the next step is raised by the difference.
  - **Model adapters:** `ModelCapabilities` has a new required field, `defaultMaxOutputTokens`. It is what the adapter sends when `ModelCall.maxOutputTokens` is undefined, from 16 to 128,000 tokens. Add it to your adapter. `modelProvider()` checks it once and throws a `TypeError` without it.
  
  Settling on real usage is unchanged. Bots on OpenAI and OpenRouter reserve exactly what they did.

### Patch Changes

- 6abca99: The README's route is `app/api/chat/[...path]/route.ts`, as `init` writes it, with `maxDuration`.
- 9ca1f1d: `askdare doctor` warns when a bot's instructions change from one read to the next, on a provider that checks that a conversation is append-only, such as Claude through `@boldare/askdare-anthropic`. It reads every prompt version's instructions twice, at least a second apart, for an anonymous visitor in the bot's language. On such a provider each change between two turns misses the prompt cache and can drop the earlier reasoning, so answers cost more. Instructions with the time to the second, a random value or a counter get the warning. A date or a clock in minutes rarely changes within that second, and the adapter's own warning outside production still sees every change. A version whose instructions throw or return no text on only one of the two reads fails the check. No line quotes the instructions. `doctor` takes up to a second longer for each such bot. Bots on OpenAI and OpenRouter get no new line, and no bot changes at runtime.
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
