---
'@boldare/askdare': patch
---

A conversation kept at OpenAI (`openaiConversations()`, the default) whose attached file expired at OpenAI, 30 days after upload, now starts over instead of failing every later turn: OpenAI refuses each request that continues it, so the visitor sees "This conversation is no longer available." and the chat opens a new conversation, as for a deleted one. Before, every message got "The assistant is temporarily unavailable." A file attached in the turn itself that is already gone asks the visitor to attach it again. Conversations in your own store keep answering with a note in the file's place, as before. See [Attachments](https://askdare.vercel.app/docs/attachments#conversations-older-than-30-days).
