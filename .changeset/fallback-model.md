---
'@boldare/askdare': minor
'@boldare/askdare-admin': minor
'@boldare/askdare-postgres': minor
'@boldare/askdare-upstash': minor
---

`createChatHandler` takes `fallback`, a function that names another model for a bot. When the bot's own model fails for a while, that model answers the rest of the turn (ADR-0047, decision 10). It is off unless set.

```ts
const backup = openai({ apiKey: process.env.BACKUP_OPENAI_API_KEY });

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  fallback: ({ botId }) => (botId === 'support' ? { provider: backup, model: 'your-backup-model' } : undefined),
});
```

- **When.** The turn's first model call failed after the usual retries, and the bot's provider calls the failure temporary, such as a rate limit, a server error, an overload, a timeout or a lost connection. Nothing had reached the visitor and no tool had run. Never after a refusal, a blocked message, a spend limit or another setup error. Never in a turn that answers an approval card, in a compacted conversation, or for `askdare eval`. The console's playground falls back like the chat.
- **For how long.** The rest of that turn. The next turn tries the bot's own model first.
- **What it takes.** `{ provider, model }`: any provider that `provider` takes, and a model as `defineBot` takes it. The bot's own model settings don't carry over. The function gets `{ botId }` only, and returns `undefined` for a bot without a fallback.
- **What it needs.** A conversation store that keeps items, and `files` for bots with attachments. `createChatHandler` throws otherwise.
- **Checks.** The bot is checked on the fallback's provider, with the fallback's model, when it first gets it. `askdare doctor` checks it too, after a line that says where the conversation goes.
- **When the fallback can't be had.** When the function fails or the bot fails its checks, the turn ends with the bot's own error. `onError` also gets `bot_unavailable` in askdare's words, never the function's error. When the fallback's own call fails, the turn ends with that error.
- **Reports.** `onUsage` gets the model that answered, and `fallbackFrom: { model, provider }` names the bot's own. `onError` still gets the bot's own failure. The fallback's call reserves its own budget. A turn that moved has no `costUsd`, since the bot's failed call may have been billed.
- **Privacy.** The conversation goes to the fallback's provider, which is a second company when it isn't the bot's own. The earlier reasoning stays behind, and the prompt cache starts empty.

Admin store: `AdminTurnRecord` has `fallback?: true`, and `AdminDayRow` has `fallbackTurns?: number`, the turns that moved to a fallback model, on that model's row. A row without it reads as 0. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` count them. **A store of your own must count them too, or it fails `adminStoreContract`:** add each turn with `fallback` to `fallbackTurns` in the row of the model that answered. The dashboard of `@boldare/askdare-admin` shows them with the turns.

**Postgres:** admin migration 6 adds `fallback_turns` to the daily turn table, with a default of 0. Run `npx askdare-postgres migrate` before you deploy. Until then this version can't write turns to the admin store or read the dashboard's days, though the chat goes on.

**Upstash:** no migration.

Bots without `fallback` behave as before.
