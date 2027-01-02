# @boldare/askdare-s3

## 0.3.0

### Minor Changes

- 8aa29ad: Needs `@boldare/askdare` 0.10: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.9 doesn't get it from its `^` range.

### Patch Changes

- Updated dependencies [6fd5c0e]
- Updated dependencies [4772544]
- Updated dependencies [7b7207f]
- Updated dependencies [020cdc3]
- Updated dependencies [8fc1138]
- Updated dependencies [480e07e]
- Updated dependencies [3d5ec90]
- Updated dependencies [5d81d63]
- Updated dependencies [9a8c2a5]
- Updated dependencies [269ee4f]
- Updated dependencies [6abca99]
- Updated dependencies [6d69c26]
- Updated dependencies [69203ec]
- Updated dependencies [9ca1f1d]
- Updated dependencies [6c60ba8]
- Updated dependencies [9fb7455]
- Updated dependencies [a94c799]
- Updated dependencies [d8f32c1]
- Updated dependencies [33ba7e3]
- Updated dependencies [4d63448]
- Updated dependencies [d195059]
- Updated dependencies [2e9c49c]
- Updated dependencies [bf83ccf]
- Updated dependencies [e87a8fa]
- Updated dependencies [b924284]
- Updated dependencies [14e8bce]
- Updated dependencies [b8649a3]
- Updated dependencies [115c91d]
- Updated dependencies [4327897]
- Updated dependencies [54ffc92]
- Updated dependencies [b600f45]
- Updated dependencies [71eb8de]
- Updated dependencies [984fb01]
  - @boldare/askdare@0.10.0

## 0.2.0

### Minor Changes

- 43da0b9: Needs `@boldare/askdare` 0.9: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.8 doesn't get it from its `^` range.

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0

## 0.1.0

### Minor Changes

- 1b7d0ee: New package `@boldare/askdare-s3`: a file store that keeps visitors' attachments in your own private bucket on AWS S3, Cloudflare R2 or MinIO, instead of OpenAI Files (ADR-0037). Pass `s3Files({ bucket, region?, endpoint?, credentials, forcePathStyle?, prefix? })` as the handler's file store; `credentials` can be a function that resolves them before each request, such as an AWS SDK provider for an IAM role.
  
  Each file is one object under `<prefix><id>`, with a random 128-bit ID that names no bot, visitor or file, its type as `Content-Type` and its name in the object's metadata. `sweep` deletes files older than the retention, in batches of up to 1,000, and only keys of askdare's shape under the prefix. `diagnose()` (run by `doctor`) writes, reads, deletes and lists a test file, and names the S3 error code and the fix when a step fails. The add-on logs nothing, and its errors carry S3 error codes and request IDs only, never keys, names, bytes or credentials. It signs requests itself (SigV4) and has no dependencies. The README shows how to set up each provider with encryption, a lifecycle rule and a least-privilege policy.
  
  Use it with `@boldare/askdare` 0.8 or later and a conversation store that keeps items, such as `postgresConversations()`. See [Attachments, in your own storage](https://askdare.vercel.app/docs/attachments#in-your-own-storage) and the package's README.
  
  Not yet verified against AWS S3 or Cloudflare R2: this release is tested against MinIO, with path-style URLs. Please report anything that behaves differently on your provider.

### Patch Changes

- Updated dependencies [71ad627]
- Updated dependencies [5a6792c]
- Updated dependencies [932cd1c]
- Updated dependencies [325a0f5]
- Updated dependencies [98ac49f]
- Updated dependencies [a6ed242]
- Updated dependencies [92e1ae6]
- Updated dependencies [0c790cc]
- Updated dependencies [e872465]
- Updated dependencies [c305b56]
- Updated dependencies
- Updated dependencies [a147682]
- Updated dependencies [5ea7014]
- Updated dependencies [0abdf89]
- Updated dependencies [18e6611]
- Updated dependencies [6979228]
- Updated dependencies [e6eb63c]
  - @boldare/askdare@0.8.0
