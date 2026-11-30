---
"@boldare/askdare": minor
---

`npx @boldare/askdare eval` runs your test cases (`evals/*.eval.json`) against the running app and tells you what regressed. Turn the endpoint on with `createChatHandler({ eval: {} })`, record a baseline with `--update-baseline` (3 runs of every case, committed as `evals/baseline.json`), then run `eval` after every change to instructions, documents, model or retrieval:

- A case **regresses** when it passed every baseline run and fails every run now, after two re-runs (`--retries`). Fixes, new, changed, flaky and failing cases are listed, and the pass rate comes with a noise band measured from the baseline.
- **Exit codes** for CI: `0` nothing regressed; `1` a regression, a failed `notSay` check, or (without a baseline, or with `--fail-on fail`) a case that fails every run; `2` the run couldn't run or finish (an invalid or draft case file, the app unreachable, a wrong `CHAT_SECRET`, the budget refused or spent, OpenAI out of credit). Graded checks inform and never fail the run in 0.8.
- **A token budget** per run (`--max-tokens`, default 1,000,000), estimated before the run starts.
- **Reports:** `--reporter pretty`, `junit=<file>` and `json=<file>` (a versioned report), combined as you like. Answers appear only with `--answers`.
- Filter with `--bot`, `--case` and `--tag`; point at another app with `--url`, `--base-path` and `--env-file`.

See "Testing answers" in the docs for the baseline, reading a report and a GitHub Actions job.
