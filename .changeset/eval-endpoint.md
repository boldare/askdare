---
"@boldare/askdare": minor
---

Regression tests for a bot's answers, part 1 (ADR-0035): the case format and the endpoint `askdare eval` will run against.

- **`createChatHandler({ eval: {} })`** turns on `POST <basePath>/eval`, reachable only with an eval token minted from `CHAT_SECRET`. It runs one case through the chat's own turn path, as an anonymous visitor in the case's language, and answers its checks, citations, tools and usage. Eval turns count toward each bot's `dailyTokens` and skip the per-visitor limits, `onTranscript`, `onFeedback` and the admin store; handoffs and forms are recorded, never delivered; the conversation is deleted when the run ends. Without `eval`, `/eval` answers 404. `eval.grader` and `eval.cases` are typed for the grader and the console's Tests view, which come later in 0.8.
- **Case files** (`evals/*.eval.json`, format version 1) with a published JSON Schema, `@boldare/askdare/eval.schema.json`, and the types `EvalOptions`, `EvalFile`, `EvalCase` and `EvalExpect` from `@boldare/askdare/next`. The deterministic checks: `facts`, `cite` (by the knowledge path `kb sync` stores), the always-on `noInventedSources`, `notSay`, `handoff`, `form` and `tools`, with `grounded` as a warning. The graded checks (`reference`, `declines`, `rubric`, `answerLanguage`) are accepted and reported as not graded until the grader lands.
- **`source`** on `ChatUsageReport` and on the tools' `ToolContext`: `'chat'`, `'console'` or `'eval'`, so cost tracking can tell turns apart and a tool with side effects can stub them outside the chat.

See [Testing answers](https://askdare.vercel.app/docs/eval).
