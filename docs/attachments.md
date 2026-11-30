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

Uploads are limited per visitor and per IP per hour (`limits.uploadsPerVisitorPerHour`, default 20; `limits.uploadsPerIpPerHour`, default 60) and per bot per day (`limits.uploadsPerDay`, default 500). Files that are uploaded but never sent cost no tokens, but they take up storage in your OpenAI project until they expire.

## What the widget does

- A paperclip button opens the file picker. Files can also be pasted or dropped onto the chat.
- Images are downsized to 2048 px on the long edge and re-encoded as JPEG in the browser. That keeps uploads small, drops EXIF data such as the GPS position, and converts HEIC photos where the browser can decode them.
- Each file is uploaded as soon as it is chosen; the message is sent once every upload has finished.

## What the server does

- Detects the type from the file's bytes, never from its name or Content-Type. SVG, animated GIFs and anything else are refused.
- Uploads the file to OpenAI with purpose `user_data`. Files expire after 30 days, and are deleted earlier when the visitor deletes the conversation.
- Returns an encrypted handle instead of the OpenAI file ID. Handles are bound to the bot and the visitor and expire after 1 hour.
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

After a page reload the conversation shows how many files a message had, not the files themselves: OpenAI does not let you download `user_data` files.

## Conversations older than 30 days

A conversation can outlive its files: OpenAI deletes them after 30 days, while your conversation store keeps the conversation as long as your retention says. What happens next depends on the store:

- **Your own store** (`memoryConversations()`, `postgresConversations()` or a [custom store](custom-store.md)) sends the whole conversation on every turn, old files included. When OpenAI answers that a file is gone, askdare sends that turn again once, with a short note in the file's place, such as `[An attached PDF is no longer available.]`. The model can't see the file any more, so it answers from what the conversation said about it. The stored conversation doesn't change: each later turn finds the file gone again, which costs one failed request before the answer starts. History still shows that the message had a file.
- **`openaiConversations()`** (the default) keeps the conversation at OpenAI and sends only each turn's new message, so askdare never sends an old file ID again; the conversation's earlier items, files included, are OpenAI's to handle.

A visitor who needs the file again can attach it again.

## Privacy

Uploaded files are stored by OpenAI under your project until they expire or are deleted. Mention this in your privacy policy, and keep attachments off for bots that don't need them.
