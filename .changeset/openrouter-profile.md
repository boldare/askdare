---
'@boldare/askdare': minor
---

Bots can run on [OpenRouter](https://openrouter.ai) instead of OpenAI: pass `provider: openRouter()` to `createChatHandler` and set `OPENROUTER_API_KEY`. `docs/providers.md` lists the models our live tests passed on, with the settings to copy: Claude Haiku 5.5, Claude Sonnet 5.6 and GLM 5.3.

```ts
import { createChatHandler, openRouter } from '@boldare/askdare/next';

export const { GET, POST, DELETE, OPTIONS } = createChatHandler({
  bots: [support],
  conversations: postgresConversations(),
  provider: openRouter({ models: { 'vendor/model': { promptCache: true } } }),
});
```

- **Your own store:** OpenRouter keeps no conversations, so `conversations` must be a store that keeps items, such as `postgresConversations()`.
- **Privacy:** by default, messages go only to upstream providers with zero data retention that don't train on them. `routing` relaxes it.
- **Startup checks:** a bot that uses what only OpenAI has (vector stores, moderation, voice, web search, compaction, Flex) is refused with what to change. Attachments and `model.verbosity` are refused too (`model.reasoning.effort` works), and so are model IDs that bring their own tools or routing: `:online`, presets and `openrouter/…` routers.
- **Costs:** `ChatUsageReport.costUsd` is what OpenRouter says it charged for a turn. It is absent on OpenAI.
- **Errors:** a bad key, no credits, an unknown model and a conversation that is too long each get their own message, a guardrail that blocks a message ends the turn with `content_blocked` and the conversation goes on without that message, and `askdare doctor` checks the key, its credit limit and the model.

Nothing changes for bots on OpenAI.
