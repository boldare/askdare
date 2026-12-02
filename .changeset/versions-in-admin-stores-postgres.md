---
"@boldare/askdare-postgres": minor
---

`postgresAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): every turn, rating, transcript and handoff or lead count is stored with the version that answered, the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`.

Run `npx askdare-postgres migrate` once before the new code serves requests: version 2 of the `admin` part adds a `version` column to the admin tables (the daily tables' keys include it) and an index for one version's conversations. Rows written before read as `default`, and none are lost. Until the new code is live, the previous version's instances can't update the daily totals: their turns, new ratings and handoff and lead counts fail (each reaches `onError` and never fails a turn) and are lost, and a rating they remove is taken off every version's total for its day. Transcripts are kept. So migrate just before the deploy.
