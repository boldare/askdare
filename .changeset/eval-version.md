---
"@boldare/askdare": minor
---

`askdare eval --version <name>` runs your test cases against a prompt version of the bot, before you give it visitors. Repeat the flag for several versions, or pass `all` for every version of each bot:

```bash
npx @boldare/askdare eval --version v1 --version shorter
```

Without the flag, eval runs each bot's own version, never the experiment's split. Results and the baseline are kept per bot, version and case, so a baseline recorded for one version is never compared with a run of another; record one for a new version with `--update-baseline --version <name>`, which keeps the other versions' entries. With `--version`, the output names each case's version (`support@shorter`), gives each version's pass rate against its own baseline, and shows a case run in several versions on one line; JUnit has a suite per bot and version, and the JSON report has `version` on every result and a `summary.versions` list. A version or bot the app doesn't have stops the run before any case, with exit code `2` and the bot's versions listed. `onUsage` reports eval turns, and the grader's call, with the version that ran. The admin console's **Tests** view gets the playground's version picker, so a `developer` can run the cases against a draft version there too.
