---
'@boldare/askdare': minor
'@boldare/askdare-postgres': minor
'@boldare/askdare-upstash': minor
---

`AdminStore` has an optional `liveChats` member: the list of live chats the admin console will answer from (ADR-0055). An entry holds the bot, the conversation, the live channel's target, the state (`waiting`, `live` or `missed`), when the chat opened, its latest activity and the name of the colleague who answers. It holds no message text and no visitor's name. Nothing in askdare writes to it yet.

The new types are `AdminLiveChat` and `AdminLiveChats`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement them. `adminStoreContract` from `@boldare/askdare/testing` checks them for a store that has the member. A store of your own without it passes as before.

Deleting a conversation removes its entry, and `sweep()` removes entries without activity within `admin.retentionDays`. A deleted conversation and a removed chat leave a mark for an hour, so a write that arrives late can't bring the chat back. A mark holds a hash, never the conversation's ID.

**Postgres:** the admin part gets migration 5, which adds the tables of the list and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then deleting a conversation and `sweep()` fail, since both also clear the list, and `askdare doctor` reports the schema as behind. Turns, ratings and transcripts are still written.

**Upstash:** no migration. The list lives under `<prefix>admin:`, and no key name holds a conversation ID.
