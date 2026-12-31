---
'@boldare/askdare': minor
'@boldare/askdare-postgres': minor
'@boldare/askdare-upstash': minor
---

The admin console can keep each bot's live chat settings, so the people who answer change them without a deploy (ADR-0057). Off unless `admin.console.live.settings` is set. Without it, nothing changes and nothing more is read.

- `settings: true`, or `{ role, fields }`. `role` is the least role that may change them, `'owner'` by default. Others who may answer read them. `fields` lists which of `enabled`, `answerIn`, `waitMinutes`, `idleMinutes`, `names` and `message` can be changed, all by default.
- The code gives each value and the console an override. A saved value applies on every instance within 30 seconds, for new requests. An open chat keeps its place, and its timeouts follow the new values.
- `enabled: false` treats a request as one made while nobody is available, and keeps a handoff form sent meanwhile as a message. Open chats go on. `message` replaces `handoff.unavailable.message`, for a bot that sets `handoff.unavailable`.
- Every stored value is checked as the code's options are. One that no longer passes is ignored for the code's value, and `onError` hears the bot and the field. When the store can't be read, the last values read stay, or the code's before any. A chat never fails because of a setting.
- A save checks the role, the bot's scope and `fields` on the server, and refuses to save over a change made since the read. `onAction` hears `{ action: 'settings', subject, bot, fields, at }`, with the fields' names and never their values. `ChatConsoleAction` is a union for this.
- `askdare doctor` names the fields the console overrides for each bot, and warns about a stored value that no longer passes.
- `AdminStore` has an optional `liveSettings` member with `get(bots)` and `put(bot, value, expectedVersion)`. New types: `AdminLiveSettings`, `AdminLiveSettingsRecord`, `AdminLiveSettingsChange` and `AdminLiveSettingsPut`, and from `@boldare/askdare/next`, `ChatHandlerAdminConsoleLiveSettingsOptions` and `ChatConsoleLiveSetting`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement it, and `adminStoreContract` checks it for a store that has it. `settings` with a store without it stops the route from loading.

**Postgres:** the admin part gets migration 7, which adds the table `askdare_admin_live_settings` and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then the settings can't be read or saved, so the code's values apply, and `askdare doctor` reports the schema as behind. Records are still written.

**Upstash:** no migration. The settings live in one hash under `<prefix>admin:`, keyed by bot, with no expiry.
