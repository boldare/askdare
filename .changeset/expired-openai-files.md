---
"@boldare/askdare": patch
---

A conversation in your own conversation store (`memoryConversations()`, `postgresConversations()`) keeps answering after one of its attachments expired at OpenAI, 30 days after upload. When OpenAI answers that a replayed file is gone, the turn is sent again once with a short note in the file's place, such as `[An attached PDF is no longer available.]`, and compaction does the same. Before, every later turn of that conversation failed. The stored conversation doesn't change. See [Attachments](https://github.com/boldare/askdare/blob/main/docs/attachments.md#conversations-older-than-30-days).
