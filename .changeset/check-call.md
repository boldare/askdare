---
'@boldare/askdare': minor
---

`ChatUsageReport` has an optional `checks` list of `ChatCheckReport` entries, exported from `@boldare/askdare/next`. Each entry is one model check of the turn's answer, with its `kind`, `outcome`, `by`, `topics`, `model`, `usage` and `durationMs`, and never any text. A check's usage is apart from the turn's `usage`, `usageByModel` and `costUsd`, like a compaction's. The admin store's turn record adds it to the turn, puts each check's tokens under its own model in `usageByModel`, and marks a provider's charge `costPartial`, since a check's charge isn't in it. No setting turns a check on yet, so the list stays absent. It prepares the commitments guard.
