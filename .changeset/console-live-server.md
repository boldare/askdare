---
'@boldare/askdare': minor
---

The handler can run a live chat that the admin console answers (ADR-0055). The console's API and its Live view follow in their own changes. Without `admin.console.live`, nothing changes.

- `admin.console.live` in `createChatHandler`: `true`, or an object with `role` (`'reviewer'` by default, `'developer'` or `'owner'`), `notify` (by default the app's `onHandoff` when there is no `liveChannel`, a function such as `emailHandoff()`, or `false`), `url`, `offer` (`'always'` or `'open'`), `checkSeconds` (3 to 15, default 5), `sessionHours` (1 to 24 or `false`, default 8) and `onAction`. It needs `admin.store` with `liveChats`. A value out of range or an unknown key stops the route from loading.
- A bot with `handoff.live` needs a `liveChannel` or `admin.console.live`. With the console alone, a request opens a chat that only the console can answer, and the notice hears of it first. A bot with a handoff form then needs a notice, since askdare stores no form values. `handoff.live.wholeConversation` still needs a `liveChannel`.
- `offer: 'open'` offers a person only while someone who may answer has the console open and takes chats. It is the default without a live channel and without a notice. The bot's own `available` still applies. A bot with 200 open chats offers nobody until one ends. A handoff form sent when nobody is there any more is kept as a message.
- With a live channel too, chats open there as before, and the console lists them. If the channel can't open a thread, the chat opens for the console when someone has it open.
- `LiveChannel` has an optional `post()`. askdare calls it after a reply written in the console is stored, so the channel's thread shows it. `memoryLiveChannel()` records it and has a `post: false` option.
- `ChatHandoffReport` has an optional `live: { url? }` when a request opens a live chat in an app with `admin.console.live`. `emailHandoff()` then says that the visitor is waiting now, with the link. `webhookHandoff()` sends it with the report.
- The list of live chats in the admin store is kept up to date. It holds no message text and no visitor's name. Deleting a conversation removes its entry.
