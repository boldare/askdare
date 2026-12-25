---
'@boldare/askdare': minor
---

Voice and moderation from a provider you name. `services` in `createChatHandler` says who transcribes dictations and who moderates messages, so a bot on another provider, such as OpenRouter, can keep `voice` and `moderation`.

```ts
import { createChatHandler, openai, openRouter } from '@boldare/askdare/next';

const speech = openai({ apiKey: process.env.SPEECH_OPENAI_KEY });

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: openRouter({ models }),
  services: { transcription: speech, moderation: speech },
});
```

- **Never implied.** An `OPENAI_API_KEY` in the environment isn't enough. A bot whose provider has no transcription or moderation is still refused, and the message now names `services.transcription` or `services.moderation`.
- **For every bot that uses it.** A named service transcribes or moderates for each bot with `voice` or `moderation`, bots on OpenAI included.
- **`openai()` or a function.** A function gets `{ botId }` and returns `openai()`, with the rules of a provider function. It runs for each operation. When it returns nothing, throws, returns something else or takes longer than 10 seconds, the bot answers `bot_unavailable`, and the log names the bot and the option, never the error. Other providers, such as `openRouter()`, are refused.
- **`askdare doctor`** checks each service's key and model for every bot that uses it, and says where the bot's recordings and messages go.
- New type: `ChatHandlerServicesOptions`, from `@boldare/askdare/next`.

Nothing changes without `services`.
