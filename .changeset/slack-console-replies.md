---
'@boldare/askdare-slack': minor
---

Replies written in the admin console show in the chat's Slack thread (ADR-0055). `slackLiveChannel()` now implements the live channel's optional `post()`. When a chat lives in Slack and a colleague answers it from the console, askdare stores the reply and then posts it to the thread, so the team in Slack reads both sides.

- The post is the bold label "From the admin console" over a quote with the reply as typed. For a bot with `handoff.live.names`, the label names the colleague: "From the admin console, by Anna Kowalska". Notifications show one line that starts with the label.
- Nothing in it is parsed. A `<!channel>` or `<@U…>` in the reply notifies nobody, and nothing is linked or unfurled. Markdown marks show as typed. No such post starts with "Visitor", so the thread's instructions still hold.
- A post that would pass Slack's 4,000 characters once escaped and labelled is cut and ends with "…".
- A `429` gets one retry after its `Retry-After`, as the visitor's messages do. If the post fails, the reply still reaches the visitor, and `onError` hears the error's class name.
- A ✅ on the post ends the chat, as on any message in the thread. Slack's event for the post is ignored, so the visitor never gets the reply twice.
- No new option and no new Slack scope. It needs `@boldare/askdare` 0.10, which calls `post()`, and its peer range on core says so. `askdare doctor` no longer warns that the Slack thread won't show the console's replies.
