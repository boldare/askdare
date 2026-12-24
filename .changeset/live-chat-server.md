---
'@boldare/askdare': minor
---

Live chat on the server (ADR-0044): after a handoff, a person from your team can write to the visitor in the same chat from their own tool, while the bot stays silent.

```ts
defineBot({ id: 'support', /* … */ handoff: { live: true } });

createChatHandler({ bots, liveChannel });
```

- **`handoff.live`** in `defineBot`: `true`, or `{ waitMinutes, idleMinutes, names, limits: { perMinute, perConversation } }` (defaults 10, 30, `false`, 10 and 200). A bot with `live` needs `liveChannel` in `createChatHandler`, checked when the route loads. A bot without `live` uses `onHandoff` when it is set, and the live channel's one-way post otherwise.
- **`liveChannel`** in `createChatHandler` takes a `LiveChannel` (`open`, `send`, `close`, `receive`); new types `LiveChannel`, `LiveEvent` and `LiveEndReason` from `@boldare/askdare/next`, `LiveChatConfig` and `LiveChatLimits` from `@boldare/askdare`, and `memoryLiveChannel()` from `@boldare/askdare/testing` for tests. Its vendor calls `POST <basePath>/handoff/<name>`, which only the channel's `receive` authenticates; events are applied once each, after the response.
- **New states** `waiting`, `live`, `ended` and `missed` in the `handoff` event, `POST /handoff`, `POST /forms` and the history; the history marks a person's messages `author: 'person'` (and `name` with `names: true`).
- **`POST /live`** reads the person's messages after a cursor and takes the visitor's message to the person, with no model call and its own limits. `POST /messages` answers `409` with the new error code `live_chat` while a person is asked or writing.
- **The bot's input checks** (`onInput`, moderation) run on the visitor's messages to a person too, before they reach the team's tool or the conversation: a redacted message goes redacted, and a blocked one goes nowhere, with the explanation in the chat (`422`, `content_blocked`). A message is delivered although the visitor leaves the page during the check.
- What both sides write in a live chat is part of what the bot's next turn reserves from the token budgets. A conversation's history now brings that reservation to three quarters of the smallest daily budget at most, so a very long one can't refuse the bot's answers for good.
- **Reads are bounded:** 60 a minute per visitor and 600 per IP address (30 busy chats behind one address), each a page or a few of the store, even with an unknown cursor.
- The kill switch (`ASKDARE_DISABLED=true`) refuses the live channel's events too, with a `503`, so Slack sends them again.
- Timeouts need no scheduler: they are applied whenever the state is read. The admin console shows a person's messages and the live states, and a live handoff counts once as sent.
- A 0.8 client refuses a history page with one of the new states: update clients with the server.
