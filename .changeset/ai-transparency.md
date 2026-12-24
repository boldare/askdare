---
'@boldare/askdare': minor
---

Answers are marked as AI-generated for software, and bots say they are an AI when asked (AI Act, Article 50; ADR-0045). Both are on by default for every bot.

- **`transparency.marking`:** an answer the model wrote carries `ai: true` on `message.end` and in `POST /history`, `ai` on `ChatMessage`, and `ai-disclosure="ai-autonomous"` on its `Message` element. Visitors see no difference. An answer that `onOutput` redacted keeps the mark; a person's message in a live chat has none. The field is additive: older clients ignore it.
- **`transparency.selfDisclosure`:** one rule after the bot's instructions, about 60 tokens per model call. Asked whether it is a person, or taken for one, the bot is told to say it is an AI assistant, whatever persona it has.
- **To turn either off:** `defineBot({ transparency: { marking: false, selfDisclosure: false } })`. `askdare doctor` lists each one that is off.
- **`onTranscript`** reports gain `ai` and `model`. The console's transcripts say which answers are AI-generated, and by which model when it is known.

These marks don't replace a watermark in the text itself. OpenAI's is off by default in the API: see [Compliance](https://askdare.vercel.app/docs/compliance#marking-of-generated-content) for how to turn it on.
