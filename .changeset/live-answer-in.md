---
'@boldare/askdare': minor
---

A bot chooses where its live chats are answered, with `handoff.live.answerIn` (ADR-0057). Without it, nothing changes.

- `'both'`, the default, opens a chat wherever `createChatHandler` has set something up, as before: the `liveChannel`, `admin.console.live` or both.
- `'channel'` opens it in the `liveChannel` only. The chat stays off the admin console's list, the console can't reply to it or end it, and its handoff report carries no `live`.
- `'console'` opens it in the admin console only. Nothing reaches the `liveChannel`: no request, no visitor's message, no reply and no end. The team hears of it through `admin.console.live.notify`, else `onHandoff`, and `offer` takes the default of an app without a channel.
- A value that names a place the handler hasn't set up stops the route from loading. So does `'console'` with `wholeConversation`, or with a form whose details nothing would receive.
- A chat keeps the place it opened in when the value changes.
- `askdare doctor` says where each bot's live chats are answered.
