---
'@boldare/askdare-s3': minor
---

New package `@boldare/askdare-s3`: a file store that keeps visitors' attachments in your own private bucket on AWS S3, Cloudflare R2 or MinIO, instead of OpenAI Files (ADR-0037). Pass `s3Files({ bucket, region?, endpoint?, credentials, forcePathStyle?, prefix? })` as the handler's file store; `credentials` can be a function that resolves them before each request, such as an AWS SDK provider for an IAM role.

Each file is one object under `<prefix><id>`, with a random 128-bit ID that names no bot, visitor or file, its type as `Content-Type` and its name in the object's metadata. `sweep` deletes files older than the retention, in batches of up to 1,000, and only keys of askdare's shape under the prefix. `diagnose()` (run by `doctor`) writes, reads, deletes and lists a test file, and names the S3 error code and the fix when a step fails. The add-on logs nothing, and its errors carry S3 error codes and request IDs only, never keys, names, bytes or credentials. It signs requests itself (SigV4) and has no dependencies. The README shows how to set up each provider with encryption, a lifecycle rule and a least-privilege policy.

Use it with `@boldare/askdare` 0.8 or later and a conversation store that keeps items, such as `postgresConversations()`. See [Attachments, in your own storage](https://askdare.vercel.app/docs/attachments#in-your-own-storage) and the package's README.

Not yet verified against AWS S3 or Cloudflare R2: this release is tested against MinIO, with path-style URLs. Please report anything that behaves differently on your provider.
