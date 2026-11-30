---
"@boldare/askdare": patch
---

`adminStoreContract` in `@boldare/askdare/testing` checks prompt versions: the daily rows kept apart per version, the `version` filter of `days`, `conversations` and `ratings` and its refusal without a `bot`, a conversation having its first turn's version, and a record without a version reading as `default`.
