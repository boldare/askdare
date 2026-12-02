---
"@boldare/askdare-upstash": minor
---

`upstashAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`, the lists through a per-version index beside the per-bot one.

Nothing to run on upgrade. Daily totals recorded before read as the `default` version. The conversation and rating lists filter by version from the upgrade on: records from before show without a version filter.

Not yet verified against a hosted Upstash database: this release is tested against Redis behind Upstash's REST proxy.
