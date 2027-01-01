---
'@boldare/askdare': minor
---

A `native` item in a conversation can list the items it repeats: `covers`, their IDs. A model provider whose own format holds more than askdare's neutral items stores its content this way, appended together with them, and reads it back in their place. Every other provider reads the neutral items, so a bot that changes provider keeps what was said and done. `conversationStoreContract` now checks that an item store keeps `covers` and the IDs it names. A store that keeps each item as written, as the docs ask, passes without a change.

On a provider that keeps refusing a conversation while a declined answer stays in it, a declined answer now runs none of its tool calls, the turn ends with `content_filter`, and a fixed note, `[askdare:declined]`, keeps the turn out of every later request. History still shows the visitor's message. `@boldare/askdare-anthropic` works this way. Bots on OpenAI and OpenRouter send exactly what they sent before.
