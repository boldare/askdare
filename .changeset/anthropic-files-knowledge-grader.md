---
'@boldare/askdare-anthropic': minor
'@boldare/askdare': minor
---

`@boldare/askdare-anthropic` now takes attachments, answers from your own knowledge index and grades eval runs (ADR-0047, decision 4).

- **Attachments.** With `files` in `createChatHandler`, a bot on Claude takes images (PNG, JPEG, WebP and GIF) and PDFs. Every turn sends their bytes inline from your file store, never to Anthropic's Files API. Without `files`, `attachments` is still refused at startup. A file Claude can't read answers "This message cannot be processed.", and later turns leave that message out.
- **Knowledge.** `knowledge.index` works as on OpenAI. Claude searches your index and cites with askdare's own markers, which survive a reload and a change of provider. `knowledge.vectorStoreId` stays refused.
- **The eval grader.** `anthropic({ models: { [id]: { structuredOutputs: true } } })` lets that model grade eval runs with Claude's structured outputs. `eval.grader` on a model without it is refused at startup, as on OpenRouter.

```ts
provider: anthropic({ models: { 'claude-sonnet-5-6': { structuredOutputs: true } } }),
eval: { grader: { model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } } } },
```

In `@boldare/askdare`, for model adapters (experimental):

- `capabilities.model(id)` may return `structuredOutputs: true`. Such a model may be `eval.grader`. askdare sends it one call with `outputSchema`, no tools and the grader's prompt, and reads the verdicts from its answer. `eval.grader` on a model without it is refused at startup, or answers `bot_unavailable` when a provider function first returns the adapter. Before, every adapter refused graded cases.
- `ModelCall.outputSchema` is set on that call. When the provider says the answer broke the schema, end with a `done` without a message. The case is then reported as not graded.

Bots on OpenAI and OpenRouter send and behave as before.
