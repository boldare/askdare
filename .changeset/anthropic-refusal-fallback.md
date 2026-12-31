---
'@boldare/askdare-anthropic': minor
'@boldare/askdare': minor
'@boldare/askdare-postgres': minor
'@boldare/askdare-upstash': minor
---

`@boldare/askdare-anthropic` can let Anthropic try another model after a refusal (ADR-0047, decision 4). It is off by default and set per model:

```ts
anthropic({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } })
```

- When that model declines, Anthropic retries on the model it recommends, a beta of its API. Another model then answers. The visitor gets one answer, and a call the declining model began never runs. A refusal from the last model ends the turn as before.
- Not every model has a fallback. `askdare doctor` checks the bot's model, and a model that refuses the option answers `bot_unavailable` with what to change.
- Turning the option off later keeps stored conversations working.
- Anthropic's API takes the option: its live tests passed. A real handover after a refusal hasn't run live.

Every attempt counts in budgets and reports, at its own model's price. `ChatUsageReport` has an optional `usageByModel`: each model's tokens when more than one model ran in a turn. `model` is still the model that answered. `AdminTurnRecord` has the same field. A part without tokens adds no row, and `adminStoreContract` checks that. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` add each part to its model's daily row and count the turn once, so the dashboard prices each part at its model. `adminStoreContract` checks it. A store of your own fails that check until it handles the field, and until then counts the whole turn under `model`. The experimental `ModelEvent` `done` has an optional `attempts` for a call that a provider ran on more than one model.
