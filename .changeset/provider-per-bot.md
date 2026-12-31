---
'@boldare/askdare': minor
---

A provider and a key per bot. `provider` in `createChatHandler` also takes a function that picks one for each bot, and `openai()` gives OpenAI with a key of its own.

```ts
import { createChatHandler, openai } from '@boldare/askdare/next';

const docs = openai(); // OPENAI_API_KEY

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: async ({ botId }) => (botId === 'docs' ? docs : providerFor(botId)),
});
```

- **The function** gets the bot's ID and nothing else. It runs for each operation that needs a model, so a rotated key works at once. Return the same provider while the key is the same. A new one means a new client.
- **No silent default.** A function that returns nothing, throws, returns something that isn't a provider or takes longer than 10 seconds answers `bot_unavailable`. The log names the bot, never the error, which could hold a key.
- **Checks per bot.** Each bot is checked when it first gets a provider, once per bot and provider. A bot that uses what its provider lacks answers `bot_unavailable`. `askdare doctor` resolves every bot and checks each with its own provider and key.
- **With a function**, `conversations` must be a store that keeps items (`openaiConversations()` is refused), bots with attachments need `files`, and `openaiApiKey` can't be set.
- **`openai({ apiKey, baseURL })`** keeps vector stores, moderation, voice and web search, on that key. It needs a store that keeps items, and `files` for attachments. With `apiKey`, it takes no organization, project, base URL or custom headers from the environment. It never follows a redirect.
- **A given key never falls back.** `openai({ apiKey })` or `openRouter({ apiKey })` with an empty or undefined key answers `bot_unavailable` instead of using `OPENAI_API_KEY` or `OPENROUTER_API_KEY`.

**Upgrading:** `openRouter({ apiKey })` used `OPENROUTER_API_KEY` when the key you gave was `undefined`. It no longer does, so the bot answers `bot_unavailable`. Leave `apiKey` out to use the variable. Nothing else changes without the new options.
