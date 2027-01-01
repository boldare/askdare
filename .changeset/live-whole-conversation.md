---
'@boldare/askdare': minor
'@boldare/askdare-slack': minor
---

The whole conversation when a live chat starts. With `handoff.live.wholeConversation`, the person who joins can read the conversation from its first message. The request keeps the newest messages, and the earlier ones follow in its thread, oldest first.

```ts
defineBot({
  // …
  handoff: {
    content: 'transcript',
    live: { wholeConversation: true }, // or { maxMessages: 200, maxCharacters: 100_000 }
  },
});
```

- Off by default. It needs `handoff.content: 'transcript'`. With another content level the bot is refused at startup.
- `maxMessages` is 1 to 1,000, default 200. `maxCharacters` is 4,000 to 400,000, default 100,000. They count back from the newest message the request carries, the request's own included. Older messages are left out, and the thread says how many.
- The posting runs after the chat opens and never delays it. It stops when the chat ends, when the conversation is deleted, or after 150 seconds. Keep the route's `maxDuration` at least the bot's `turnTimeoutMs` plus 160 seconds. If the posts stop on an error or at the deadline, the thread says that earlier messages are missing, and `onError` hears the error's name only.
- `LiveChannel` gains an optional `earlier(target, conversation, signal)`, with the new types `LiveEarlierConversation` and `LiveEarlierMessage` from `@boldare/askdare/next`, and `LiveWholeConversation` from `@boldare/askdare`. A bot with the setting and a live channel without the method is refused at startup. `memoryLiveChannel()` records the call.
- `slackLiveChannel()` posts the earlier messages in the request's thread, in posts of at most 4,000 characters, about one a second. Each post starts with a line of its own, and every message is escaped and quoted under Visitor, Bot or Team.
- More personal data goes to Slack and stays there under your workspace's retention. Deleting the conversation in askdare doesn't delete it from Slack.

Bots without it behave as before.
