---
"@boldare/askdare": minor
---

An `owner` deletes a conversation from the admin console, for a deletion request: its review has a **Delete** button that asks first, then deletes the conversation's admin records (turns, ratings with their comments, the transcript), the conversation in your conversation store and the files attached in it, in the same order as a visitor's own delete. Daily totals keep counting it. Other roles don't see the button, and the server answers `404` to them; an `owner` limited to some bots deletes only those bots' conversations. See "Deletion requests" in the admin docs.
