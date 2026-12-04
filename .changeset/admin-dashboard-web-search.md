---
'@boldare/askdare-admin': minor
---

The dashboard shows web search fees. Pass your price per 1,000 web search calls, from OpenAI's pricing page, beside the token prices:

```ts
adminDashboard({
  prices: { 'your-model-id': { input: 1.25, cachedInput: 0.125, output: 10 } },
  toolPrices: { webSearch: { per1000Calls: 10 } },
});
```

Web search gets a tile of its own and a column by bot and model and in the Versions view, and the costs (the total, each day's and each version's) include its fee. Without `toolPrices`, the searches are counted, their fee shows "no price", and the costs stay as they were. It needs the admin store's web search counts: `@boldare/askdare`, `@boldare/askdare-postgres` (migration 3 of the admin part) and `@boldare/askdare-upstash` from this release. Turns recorded before have no count and read as none. New type: `AdminToolPrices`.
