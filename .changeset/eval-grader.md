---
"@boldare/askdare": minor
---

Regression tests for a bot's answers, part 2 (ADR-0035): the grader.

- **`createChatHandler({ eval: { grader: { model } } })`** grades the cases' `reference`, `declines`, `rubric` and `answerLanguage` checks with a model the app chooses. `model` takes what a bot's `model` takes: an ID, or `{ id, reasoning: { effort }, verbosity }`. askdare names no model and has no default; a case with graded checks sent to an app without a grader is refused before any turn runs, naming `eval.grader`.
- **One grader call per run of a case**, only when the deterministic checks passed, with strict Structured Outputs and `store: false`. The bot's answer and its cited passages reach the grader JSON-encoded inside the `untrusted_tool_result` wrapper; the case's `notes` never do. Verdicts are pass or fail with a reason of at most 200 characters, or not graded with why (a deterministic failure, a blocked turn, a refusal, cut-off or malformed output). Graded verdicts are reported and never fail a run.
- **The grader's tokens** count toward the bot's `dailyTokens`, reach `onUsage` as their own report with `source: 'eval'`, and come back in the run's result apart from the turns' usage. Every result names the grader prompt's version.

See [Testing answers](https://askdare.vercel.app/docs/eval).
