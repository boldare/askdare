---
'@boldare/askdare': minor
---

Live chat (ADR-0044): after a handoff, a person from your team can write to the visitor in the same chat from their own tool, such as Slack with the new `@boldare/askdare-slack`, while the bot stays silent.

```ts
defineBot({ id: 'support', /* … */ handoff: { live: true } });

createChatHandler({ bots, liveChannel });
```

**On the server**

- **`handoff.live`** in `defineBot`: `true`, or `{ waitMinutes, idleMinutes, names, limits: { perMinute, perConversation } }` (defaults 10, 30, `false`, 10 and 200). A bot with `live` needs `liveChannel` in `createChatHandler`, checked when the route loads. A bot without `live` uses `onHandoff` when it is set, and the live channel's one-way post otherwise.
- **`liveChannel`** in `createChatHandler` takes a `LiveChannel` (`open`, `send`, `close`, `receive`); new types `LiveChannel`, `LiveEvent` and `LiveEndReason` from `@boldare/askdare/next`, `LiveChatConfig` and `LiveChatLimits` from `@boldare/askdare`, and `memoryLiveChannel()` from `@boldare/askdare/testing` for tests. Its vendor calls `POST <basePath>/handoff/<name>`, which only the channel's `receive` authenticates; events are applied once each, after the response.
- **New states** `waiting`, `live`, `ended` and `missed` in the `handoff` event, `POST /handoff`, `POST /forms` and the history; the history marks a person's messages `author: 'person'` (with `name` and `avatar` for a bot with `names: true`) and carries `notices` (`{ state, at, name? }`, the changes after a message).
- **`POST /live`** reads the person's messages after a cursor and takes the visitor's message to the person, with no model call and its own limits. `POST /messages` answers `409` with the new error code `live_chat` while a person is asked or writing.
- **The bot's input checks** (`onInput`, moderation) run on the visitor's messages to a person too, before they reach the team's tool or the conversation: a redacted message goes redacted, and a blocked one goes nowhere, with the explanation in the chat (`422`, `content_blocked`). A message is delivered although the visitor leaves the page during the check.
- What both sides write in a live chat is part of what the bot's next turn reserves from the token budgets. A conversation's history now brings that reservation to three quarters of each daily budget at most, so a very long one can't refuse the bot's answers for good.
- **Reads are bounded:** 60 a minute per visitor and 600 per IP address (30 busy chats behind one address), each a page or a few of the store, even with an unknown cursor.
- The kill switch (`ASKDARE_DISABLED=true`) refuses the live channel's events too, with a `503`, so Slack sends them again.
- Timeouts need no scheduler: they are applied whenever the state is read. The admin console shows a person's messages and the live states, and a live handoff counts once as sent.
- A 0.8 client refuses a history page with one of the new states: update clients with the server.

**In the chat window**, with no change to your code:

- **The chat** reads `POST /live` while a person is asked or writing and the page is visible: every 3 seconds, every 15 after a minute without a reply, at once when the page shows again, and not after the chat ends, starts a new conversation or unmounts. The visitor's messages go to the person with no turn of the bot, one after another so they arrive in order. Files stay in the message field for the bot. A message on its way arrives although the visitor leaves the page (`keepalive`).
- **Each change is a line in the conversation, where it happened:** "You asked to talk to a person from our team.", "Anna joined the chat." before the person's first reply, "Anna left the chat. The assistant is back." after the last message, or that nobody could join. Each is a small, muted line with its time, in the theme's colors, and a reload shows it once, in the same place. Names show only for a bot with `handoff.live.names`. `HandoffStatus` shows a one-way handoff's outcome only.
- **Over each reply** is the person's name, or `handoff.person` ("Team"), and a face: their initials, a person icon without a name, or their picture when the live channel sends one (`avatar` on `LiveEvent`, an `https:` URL on a host the channel lists in `avatarOrigins`, only for a bot with `names`). The embed page allows those hosts in its `img-src` for such a bot. The picture loads with no referrer and gives way to the initials if it fails. A chat in your own page with its own Content Security Policy needs them in `img-src` too. Replies render through the answers' Markdown and sanitizer.
- **The notice under the message field** says "You’re chatting with a person from our team." while a person writes, in place of the AI notice (yours too), with the privacy link and `data-state="live"`. The AI notice comes back when the chat ends. While nobody has joined, the field's placeholder says so. "Talk to a person" hides while a person is asked or writing.
- **Screen readers** hear each reply and line once, in order, with who wrote it, and focus never moves.
- **Events:** each of the person's replies is a `message.received` with `from: 'person'`, which the launcher's badge counts while the chat is closed.
- **New in `@boldare/askdare/react`:** `MessageAuthor` (part `author`), `MessageNotices` (place it inside `MessageList`, after each message; parts `notice`, with `data-state`, and `notice-time`), the type `ChatNotice`, `data-author="person"` on `Message`, and `author`, `name`, `avatar` and `notices` on `useMessage()`.
- **Nine new texts** in every built-in language: `handoff.asked`, `handoff.waiting`, `handoff.joined`, `handoff.joinedName`, `handoff.live`, `handoff.ended`, `handoff.endedName`, `handoff.missed` and `handoff.person`.
