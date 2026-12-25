---
'@boldare/askdare': patch
---

The docs now say what deleting a conversation does with OpenAI's store: the conversation is gone, but OpenAI keeps its messages, also when each is deleted first. If you must be able to erase what a visitor wrote, use your own conversation store, such as `@boldare/askdare-postgres`. See [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#what-deleting-does-at-openai).
