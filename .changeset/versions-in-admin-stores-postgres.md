---
"@boldare/askdare-postgres": minor
---

`postgresAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): every turn, rating, transcript and handoff or lead count is stored with the version that answered, the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`.

Run `npx askdare-postgres migrate` once before the new code serves requests: version 2 of the `admin` part adds a `version` column to the admin tables (the daily tables' keys include it) and an index for one version's conversations. Rows written before read as `default`, and none are lost. Until the new code is live, the previous version's instances can't write admin records: each failed write reaches `onError` and never fails a turn, but its record is lost, so migrate just before the deploy.
