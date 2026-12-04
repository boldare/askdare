---
'@boldare/askdare': patch
---

`askdare doctor` now warns in production about every store kept in memory, per instance, with the shared store to use instead: the turn log (resuming an answer works only on the instance that streamed it), `memoryConversations()`, `memoryFiles()` and `memoryAdminStore()`. Before, only in-memory rate limits had a warning, and the memory stores only wrote one to the logs when they started; those log warnings stay. The memory stores get a `diagnose()` for this, and the warnings are ordinary doctor checks, so an older CLI shows them too.
