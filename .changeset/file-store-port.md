---
"@boldare/askdare": minor
---

A `FileStore` port for keeping visitors' attachments in your own storage instead of OpenAI Files (ADR-0037). `@boldare/askdare` exports the port's types (`FileStore`, `StoredFile`, `StoredFileInput`, `FileStoreCheck`) and `memoryFiles()`, an in-memory store for tests and local development that warns in production. `@boldare/askdare/testing` adds `fileStoreContract`, the suite any file store can run:

```ts
import { fileStoreContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';

fileStoreContract('myFiles', () => myFiles(), { describe, it, expect });
```

Nothing uses a file store yet: attachments still go to OpenAI Files until the handler's `files` option lands. See "File store" in the custom stores guide (`docs/custom-store.md`).
