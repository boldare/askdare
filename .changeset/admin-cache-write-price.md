---
'@boldare/askdare-admin': minor
---

`AdminModelPrice` has an optional `cacheWrite`: your price per million input tokens written to the prompt cache. Some models charge more for those than for other input. The dashboard's costs use it (by day, by bot and model, by prompt version and per conversation), and the "By bot and model" table shows the cache writes beside the cached input.

Without `cacheWrite`, cache writes cost as much as other input, as before. A cost the model provider reports, such as OpenRouter's, still comes before your prices.

```ts
adminDashboard({
  prices: { 'your-model-id': { input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 } },
});
```
