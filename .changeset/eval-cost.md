---
"@boldare/askdare": minor
---

Cheaper `askdare eval` runs (ADR-0035, ADR-0036).

- **`createChatHandler({ eval: { serviceTier: 'flex' } })`** runs eval turns and the grader on OpenAI's Flex tier: half the Standard price, slower, and only on the models OpenAI lists for Flex. Eval runs only, from the CLI and the console's Tests view; a visitor's turn never runs at Flex. Left out, nothing changes.
- **When Flex has no capacity,** `askdare eval` waits 15, 30, 60 and 120 seconds between tries of that case, then reports it as not run and goes on with the others (exit code 2). It never resends at Standard prices. A project or model that refuses Flex fails the run with `bot_unavailable`, and the log names `eval.serviceTier`.
- **Docs:** "In CI" now recommends running eval rarely: a `--tag smoke` subset on pull requests that change the bot, the full set by hand and before a release, the baseline by hand only, each with its own `--max-tokens`, on a dedicated OpenAI project with a hard spend limit.

See [Testing answers](https://askdare.vercel.app/docs/eval).
