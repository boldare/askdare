---
"@boldare/askdare": minor
---

The console runs your test cases, and turns a 👎 answer into a draft one (ADR-0035, 0.8-q4).

- **`eval.cases` is live:** with the case files your route imports (`import support from '@/evals/support.eval.json'`), the admin console's new **Tests** view lists each bot's cases and runs one or all of them through the same path as `askdare eval`, with the answer, its sources and tools beside every check's verdict and reason. It needs the `developer` role and the bot in scope; its runs count against the playground's limits and each bot's budgets, reach `onUsage` with `source: 'eval'`, and their results stay in the page. A draft case can't run.
- **Draft a test case:** in a conversation's review, a 👎 answer now shows the visitor's comment and, for a `reviewer` and up, **Draft a test case**. The page builds a case file from the visitor's turns up to that answer, with email addresses, phone numbers, URLs with a query string and long numbers replaced by highlighted placeholders, an empty `expect` and `"draft": true`, to copy or download. The comment and the answer are shown beside it, never in it; nothing is stored or sent.
- **The console's page load stays within its budget:** the Tests view and the draft load on first use.

See [Admin console, Tests](https://askdare.vercel.app/docs/admin#tests) and [Testing answers](https://askdare.vercel.app/docs/eval).
