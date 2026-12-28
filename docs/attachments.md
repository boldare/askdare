# Attachments

Visitors can attach images and PDFs to their messages. The model sees images and reads PDFs (their text and page images).

## Turn it on

```ts
defineBot({
  // …
  attachments: {}, // images and PDFs, up to 4 MB, 3 per message
});
```

| Option | Default | Meaning |
| --- | --- | --- |
| `images` | `true` | PNG, JPEG, WebP and GIF |
| `pdf` | `true` | PDF documents |
| `maxBytes` | `4_000_000` | Largest file. 4 MB fits Vercel's 4.5 MB request body limit; raise it only on hosts without one |
| `maxPerMessage` | `3` | Files per message (up to 10) |
| `maxPdfPages` | `40` | Longest PDF accepted |
| `maxPerConversation` | `8` | Files per conversation, only with a [file store](#in-your-own-storage) (up to 50) |

Uploads are limited per visitor and per IP per hour (`limits.uploadsPerVisitorPerHour`, default 20; `limits.uploadsPerIpPerHour`, default 60) and per bot per day (`limits.uploadsPerDay`, default 500). Files that are uploaded but never sent cost no tokens, but they take up storage in your OpenAI project, or your file store, until they expire.

## What the widget does

- A paperclip button opens the file picker. Files can also be pasted or dropped onto the chat.
- Images are downsized to 2048 px on the long edge and re-encoded as JPEG in the browser. That keeps uploads small, drops EXIF data such as the GPS position, and converts HEIC photos where the browser can decode them.
- Each file is uploaded as soon as it is chosen; the message is sent once every upload has finished.

## What the server does

- Detects the type from the file's bytes, never from its name or Content-Type. SVG, animated GIFs and anything else are refused.
- Uploads the file to OpenAI with purpose `user_data`, or with a [file store](#in-your-own-storage) puts it there. Files expire after 30 days, and are deleted earlier when the visitor deletes the conversation.
- Returns an encrypted handle instead of the file's ID. Handles are bound to the bot and the visitor and expire after 1 hour.
- Reserves tokens for the files before the turn: 3,100 per image and 4,000 per PDF page. Pages are counted from the file itself, including compressed object streams; a PDF whose pages can't be counted is charged as if it had `maxPdfPages` pages. When the bot has tools, the reservation covers every model call the turn may make, because each call reads the files again. After the call, the budgets are charged what OpenAI reports.

### What a file costs

Measured with OpenAI's input token count endpoint on 2026-11-30, on the GPT-6 and GPT-5.6 families (`gpt-6-luna`, `gpt-6.1-terra`, `gpt-6-astra`, `gpt-5.6-luna`; `pnpm smoke attachment-tokens` repeats it):

| File | Input tokens |
| --- | --- |
| Photo from the widget, 2,048 × 1,536 | 2,942 |
| Square image, 1,600 × 1,600 or larger | 3,001, the most an image costs |
| Image, 1,024 × 1,024 | 1,229 |
| Screenshot, 800 × 500 | 481 |
| PDF page of dense text (Letter or A4) | about 1,200 |
| Scanned PDF page (Letter, A4) | 2,853, 2,988 |
| PDF page of dense text and a picture (Letter, A4) | 3,633, 3,841 |
| PDF page of text and a picture, A3 | 7,140 |

- **Images are sent with detail `high`.** OpenAI then scales them to at most 2,500 patches of 32 × 32 pixels, which is enough for photos and screenshots in a chat. With `auto`, the newest models read an image at its full size: the same photo cost 3,687 tokens, a 4,000 × 3,000 image from an API client 14,101.
- **PDFs are sent without a detail**, which is `high` on GPT-5.6 and later. A page gets a page image only when it holds a picture: text and vector drawings are read as text. Pages larger than A4 cost more than the reservation; the budgets are charged the difference after the call.
- **Older models size images their own way.** GPT-5.2 and GPT-4.1 mini ignore the detail and read a 2,048 × 2,048 image as 4,916 tokens. Earlier models read PDFs at low detail, for less than the reservation.

After a page reload the conversation shows how many files a message had, not the files themselves: OpenAI does not let you download `user_data` files, and askdare never serves a file store's files back.

## In your own storage

By default the files go to OpenAI Files, which keeps them until they expire and isn't eligible for Zero Data Retention. With a file store, they stay in your own storage, such as an S3 bucket, and every turn sends their bytes inline in the model request, so nothing is kept at OpenAI ([ADR-0037](adr/0037-file-store.md)):

```ts
import { postgresConversations } from '@boldare/askdare-postgres';
import { s3Files } from '@boldare/askdare-s3';

export const chat = createChatHandler({
  bots,
  conversations: postgresConversations(),
  files: { store: s3Files({ bucket: 'my-chat-files', region: 'eu-central-1', credentials }) },
});
```

- **Only with a conversation store that keeps items,** such as `postgresConversations()` or `memoryConversations()`. `createChatHandler` refuses `files` with `openaiConversations()`: the inline bytes would be stored in the OpenAI conversation, which isn't eligible for Zero Data Retention either.
- **Every turn sends the files again.** A 4 MB PDF adds about 5.3 MB (Base64) to each request of its conversation; photos from the widget are usually well under 1 MB. The request is the same on every turn, so the prompt cache holds. Read [Deployment](deployment.md#attachments-in-your-own-storage) for the function's memory and timeout.
- **At most `attachments.maxPerConversation` files per conversation** (default 8), since OpenAI takes at most 50 MB of files per request. One more file is refused with "This conversation can have up to 8 files. Start a new one to attach more." Files before a [compaction](own-your-data.md#6-compact-long-conversations) aren't sent again and don't count. `createChatHandler` refuses a bot whose `maxPerConversation` × `maxBytes`, Base64-encoded, would pass 50 MB, whatever its provider.
- **Deleted with their conversation,** by the visitor, the console or `sweep()`, and by `sweep()` once they are older than `files.retentionDays` (default 30), even while the conversation lives on. That also removes files uploaded but never sent. Add a lifecycle rule with the same age to the bucket as a backstop.
- **A file the store no longer has** goes to the model as a short note in its place, such as `[An attached PDF is no longer available.]`, the same on every turn.
- **`askdare doctor`** runs the store's own checks and uploads no test file to OpenAI.
- **On a model adapter that reads files,** such as [`@boldare/askdare-anthropic`](../packages/askdare-anthropic/README.md#attachments), a bot gets them inline the same way. Budgets still reserve the tokens OpenAI's measurements give per image and PDF page, and settle on the real usage when the message ends.
- A conversation started before the switch keeps its OpenAI files until they expire; both kinds are deleted with it.

Any S3-compatible bucket works with [`@boldare/askdare-s3`](../packages/askdare-s3/README.md) (AWS S3, Cloudflare R2, MinIO); `memoryFiles()` keeps files in memory for tests and local development; [Custom stores](custom-store.md#file-store) shows how to write your own.

## Conversations older than 30 days

A conversation can outlive its files: OpenAI deletes them after 30 days, while your conversation store keeps the conversation as long as your retention says. What happens next depends on the store:

- **Your own store** (`memoryConversations()`, `postgresConversations()` or a [custom store](custom-store.md)) sends the whole conversation on every turn, old files included. With a [file store](#in-your-own-storage), files are kept `files.retentionDays` (default 30), and a file it no longer has goes in as a note right away. With OpenAI Files, when OpenAI answers that a file is gone, askdare sends that turn again once, with a short note in the file's place, such as `[An attached PDF is no longer available.]`. The model can't see the file any more, so it answers from what the conversation said about it. The stored conversation doesn't change: each later turn finds the file gone again, which costs one failed request before the answer starts. History still shows that the message had a file.
- **`openaiConversations()`** (the default) keeps the conversation at OpenAI and sends only each turn's new message. Once one of its files is gone, OpenAI refuses every later turn of it, and askdare can't replace the file in a conversation OpenAI keeps. So the visitor sees "This conversation is no longer available." and the chat starts a new conversation. Use your own conversation store to keep such conversations going.

A visitor who needs the file again can attach it again.

## Privacy

Uploaded files are stored by OpenAI under your project until they expire or are deleted, or with a [file store](#in-your-own-storage) in your own storage for `files.retentionDays`. Mention this in your privacy policy, and keep attachments off for bots that don't need them.
