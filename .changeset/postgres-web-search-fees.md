---
'@boldare/askdare-postgres': minor
---

`postgresAdminStore()` counts each turn's web searches in its daily rows, for the dashboard's web search fees. The admin part gets migration 3, which adds a `web_search_calls` column with a default of 0 to the daily turn rows: no table rewrite and no backfill, and the days before read as no searches. Run `npx askdare-postgres migrate` (or `migrate()`) before deploying; `doctor` reports a schema that is behind.
