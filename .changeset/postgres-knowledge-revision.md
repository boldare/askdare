---
'@boldare/askdare-postgres': minor
---

`pgvectorIndex` implements `revision()`, so `askdare eval` can skip the cases of a bot whose knowledge hasn't changed. The knowledge part gets migration 2, which adds a `revision` column to `askdare_knowledge_indexes`. Run `npx askdare-postgres migrate` before `askdare kb sync` with this version and before deploying. Until an index is synced again, its revision is unknown and its bots' cases run.
