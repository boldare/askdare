---
'@boldare/askdare': minor
'@boldare/askdare-postgres': minor
---

`askdare eval` no longer runs a case nothing has changed for. Before a run, the app answers a fingerprint per bot, prompt version and language: a hash of the instructions with what askdare adds, the model and its settings, the tools, the knowledge (the vector store's files, or the index's `revision()`), askdare's version and, for cases with graded checks, the grader. A case whose hash and fingerprint match its baseline entry is reported from the baseline, shown as `=` and `"reused": true` in the JSON report, and costs nothing. It counts in the exit code as its baseline did. `--all` runs every case. `--update-baseline` re-runs only the cases that changed and keeps the other entries, unless you add `--all`. The estimate counts only the cases that will run. Baselines recorded before have no fingerprints, so nothing is reused until the next `--update-baseline`. Code can't be fingerprinted, such as your tools' handlers and the data they read, so run `--all` before a release.

`KnowledgeIndex` has an optional `revision()`: a short string that changes whenever the synced content changes. Without it, the cases of a bot on that index always run. `knowledgeIndexContract` checks it when an index has it.

`pgvectorIndex` implements `revision()`. The knowledge part gets migration 2, which adds a `revision` column to `askdare_knowledge_indexes`. Run `npx askdare-postgres migrate` before `askdare kb sync` with this version and before deploying. Until an index is synced again, its revision is unknown and its bots' cases run.
