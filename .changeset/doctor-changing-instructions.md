---
'@boldare/askdare': minor
'@boldare/askdare-anthropic': patch
---

`askdare doctor` warns when a bot's instructions change from one read to the next, on a provider that checks that a conversation is append-only, such as Claude through `@boldare/askdare-anthropic`. It reads every prompt version's instructions twice, at least a second apart, for an anonymous visitor in the bot's language. On such a provider each change between two turns misses the prompt cache and can drop the earlier reasoning, so answers cost more. Instructions with the time to the second, a random value or a counter get the warning. A date or a clock in minutes rarely changes within that second, and the adapter's own warning outside production still sees every change. A version whose instructions throw or return no text on only one of the two reads fails the check. No line quotes the instructions. `doctor` takes up to a second longer for each such bot. Bots on OpenAI and OpenRouter get no new line, and no bot changes at runtime.
