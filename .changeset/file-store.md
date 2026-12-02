---
'@boldare/askdare': minor
---

Attachments in your own storage: `createChatHandler({ files: { store, retentionDays } })` puts visitors' images and PDFs in your file store, such as `s3Files()` from `@boldare/askdare-s3` or `memoryFiles()`, and every turn sends their bytes inline to OpenAI, so nothing is kept at OpenAI Files (ADR-0037). Needs a conversation store that keeps items; `openaiConversations()` is refused at startup. A new `attachments.maxPerConversation` (default 8) caps the files a conversation sends, files are deleted with their conversation and by `sweep()` after `retentionDays` (default 30), a file the store no longer has goes to the model as a placeholder, and `askdare doctor` runs the store's checks instead of a test upload to OpenAI. Without `files`, nothing changes.

To write a file store of your own: `@boldare/askdare` exports the `FileStore` port's types (`FileStore`, `StoredFile`, `StoredFileInput`, `FileStoreCheck`) and `memoryFiles()`, an in-memory store for tests and local development that warns in production, and `@boldare/askdare/testing` adds `fileStoreContract`, the suite any file store can run:

```ts
import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';

fileStoreContract('myFiles', () => myFiles(), { describe, it, expect });
```

See [Attachments, in your own storage](https://askdare.vercel.app/docs/attachments#in-your-own-storage) and "File store" in [Custom stores](https://askdare.vercel.app/docs/custom-store#file-store).
