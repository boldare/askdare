# @boldare/askdare-upstash

## 0.5.0

### Minor Changes

- 7620fda: The admin store sums what the model provider says it charged by day, and counts the turns that sum may miss a part of. A count or charge that Redis can't add is left out before anything is written, instead of failing after the turn was stored. Days recorded before have none and stay priced from your own prices.
- d3543f4: `upstashAdminStore()` counts each turn's web searches in its daily rows, for the dashboard's web search fees. Nothing to migrate: days written before read as no searches.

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

## 0.4.0

### Minor Changes

- e0fd8a2: `upstashAdminStore()` keeps [prompt versions](https://askdare.vercel.app/docs/prompt-versions) (ADR-0039): the daily totals are kept per version, conversations have the version of their first turn, and `days`, `conversations` and `ratings` filter by `version` for one `bot`, the lists through a per-version index beside the per-bot one.
  
  Nothing to run on upgrade. Daily totals recorded before read as the `default` version. The conversation and rating lists filter by version from the upgrade on: records from before show without a version filter.
  
  Not yet verified against a hosted Upstash database: this release is tested against Redis behind Upstash's REST proxy.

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

## 0.3.0

### Minor Changes

- 77f74aa: Adds `upstashAdminStore()`, the `AdminStore` (ADR-0032) for sites on Upstash Redis with no SQL database. Every dashboard query is answered from counters, sorted sets and summaries kept at write time, each write and read is one atomic script, and key names hold no conversation ID, visitor or content. Records are removed by the handlers' `sweep()` and, as a backstop, expire `admin.retentionDays` after a conversation's latest record (askdare passes it with every write; the store has no retention setting of its own); daily totals expire after 400 days. It passes `adminStoreContract`.

### Patch Changes

- Updated dependencies [16d0e6a]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [c5b0d70]
- Updated dependencies [6a5145f]
- Updated dependencies [91c2e87]
- Updated dependencies [6a5145f]
  - @boldare/askdare@0.7.0

## 0.2.0

### Minor Changes

- c787d12: New `upstashTurnLog()`: keeps the events of answers being generated in Upstash Redis, so a visitor whose connection drops can resume the answer on any server instance, not only the one that wrote it (ADR-0027). Pass it as `createChatHandler({ resume: { log: upstashTurnLog() } })`; it returns the `TurnEventLog` port of `@boldare/askdare` 0.6 and passes its `turnEventLogContract`. It takes the same connection options as `upstashStore()` (`url`, `token`, `redis`, `prefix`) and `pollMs`, how often a waiting reader checks for new events (default 150 ms, since Upstash's REST API can't block on a stream).
  
  Each answer is a Redis stream that holds the answer's text and expires a few minutes after its last event; the add-on logs nothing about it. Mention the database in your privacy notice.

### Patch Changes

- Updated dependencies [6580516]
- Updated dependencies [5a837ba]
- Updated dependencies [c8e4269]
- Updated dependencies [225577a]
- Updated dependencies [87c0d04]
- Updated dependencies [e2386f1]
- Updated dependencies [64af8bb]
- Updated dependencies [ff7c762]
- Updated dependencies [e903330]
- Updated dependencies [1107680]
- Updated dependencies [94ed842]
  - @boldare/askdare@0.6.0

## 0.1.4

### Patch Changes

- c8ed689: Docs for 0.5: `privacy.md` covers the moderation calls to OpenAI and Cloudflare as a processor for the human check, `troubleshooting.md` covers guardrail blocks, the one-turn-at-a-time hold and a failing human check, `cli.md` lists doctor's note about the AI notice, `styling.md` lists the `announcement` part, and the package READMEs list what is new in 0.5 and `limits.requireSharedStore`.
- Updated dependencies [7f962ab]
- Updated dependencies [2be0e0a]
- Updated dependencies [8744972]
- Updated dependencies [b5f3c44]
- Updated dependencies [1b5c112]
- Updated dependencies [6aacbb8]
- Updated dependencies [5d745bf]
- Updated dependencies [1f19a17]
- Updated dependencies [08a1b01]
- Updated dependencies [0c0ccda]
- Updated dependencies [1b94b92]
- Updated dependencies [fe8f7d8]
- Updated dependencies [5aecb96]
- Updated dependencies [c8ed689]
- Updated dependencies [a190bcd]
- Updated dependencies [8fba8ee]
  - @boldare/askdare@0.5.0

## 0.1.3

### Patch Changes

- Updated dependencies [de9caf4]
- Updated dependencies [ca03828]
- Updated dependencies [82af455]
- Updated dependencies [1e30933]
- Updated dependencies [95fb6e2]
- Updated dependencies [e1fadd3]
- Updated dependencies [c994c50]
- Updated dependencies [3c7a2ca]
- Updated dependencies [4ff33c4]
  - @boldare/askdare@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [91e6826]
- Updated dependencies [d08bd22]
- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0

## 0.1.2-rc.0

### Patch Changes

- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0-rc.0

## 0.1.1

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [ac878e6]
- Updated dependencies [7c9fb36]
- Updated dependencies [66da550]
- Updated dependencies [c0c1a7f]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [d789913]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [9540d46]
- Updated dependencies [1c45e8a]
- Updated dependencies [8608d69]
- Updated dependencies [94a1e30]
- Updated dependencies [8d81c46]
- Updated dependencies [eb7b7aa]
  - @boldare/askdare@0.2.0

## 0.1.1-rc.0

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [7c9fb36]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [94a1e30]
  - @boldare/askdare@0.2.0-rc.0

## 0.1.0

### Minor Changes

- da333a2: First release: rate limits and budgets for `@boldare/askdare` shared across server instances, in Upstash Redis. Use it on Vercel or with several dynos: `limits: { store: upstashStore() }` in `createChatHandler`. It reads `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` and `KV_REST_API_TOKEN` from the Vercel Marketplace, and takes a key prefix to share one database between apps.

### Patch Changes

- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.
- Updated dependencies [da333a2]
- Updated dependencies [3bf0dd0]
- Updated dependencies [ef92f7a]
- Updated dependencies [13259d4]
- Updated dependencies [4b7512b]
- Updated dependencies [342a931]
- Updated dependencies [9d4a548]
- Updated dependencies [f25bb19]
- Updated dependencies [68d94e6]
- Updated dependencies [4b9cfed]
  - @boldare/askdare@0.1.0

## 0.1.0-rc.1

### Patch Changes

- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.
- Updated dependencies [f25bb19]
- Updated dependencies [68d94e6]
  - @boldare/askdare@0.1.0-rc.2

## 0.1.0-rc.0

### Minor Changes

- da333a2: First release: rate limits and budgets for `@boldare/askdare` shared across server instances, in Upstash Redis. Use it on Vercel or with several dynos: `limits: { store: upstashStore() }` in `createChatHandler`. It reads `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `KV_REST_API_URL` and `KV_REST_API_TOKEN` from the Vercel Marketplace, and takes a key prefix to share one database between apps.

### Patch Changes

- Updated dependencies [da333a2]
- Updated dependencies [ef92f7a]
  - @boldare/askdare@0.1.0-rc.0
