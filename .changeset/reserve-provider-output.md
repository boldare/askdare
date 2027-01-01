---
'@boldare/askdare': minor
'@boldare/askdare-anthropic': minor
---

Budgets reserve what a model call can really write. Before each call, askdare holds an estimate against `dailyTokens`, `dailyTokensPerIp` and `globalDailyTokens`. Its output part is now the bot's `limits.maxOutputTokens` when the bot sets it, and otherwise the default of the bot's provider. Step `limits.maxSteps`, always a turn's last, still holds `limits.maxOutputTokens`, 1,024 unless the bot sets it.

- **On Claude** through `@boldare/askdare-anthropic`, a bot without a limit of its own now holds 4,096 output tokens for each call before step `limits.maxSteps`, as much as the call may write. It held 1,024 before, so parallel turns could pass a daily budget further than on OpenAI.
- **With a provider function**, each bot holds its own provider's default.
- **With `fallback`**, the fallback's call holds what the fallback's model can write. When that is more than the bot's own model writes, the call already held for the next step is raised by the difference.
- **Model adapters:** `ModelCapabilities` has a new required field, `defaultMaxOutputTokens`. It is what the adapter sends when `ModelCall.maxOutputTokens` is undefined, from 16 to 128,000 tokens. Add it to your adapter. `modelProvider()` checks it once and throws a `TypeError` without it.

Settling on real usage is unchanged. Bots on OpenAI and OpenRouter reserve exactly what they did.
