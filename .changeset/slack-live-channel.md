---
'@boldare/askdare-slack': minor
---

New package `@boldare/askdare-slack`: a live channel for handoff and live chat in a Slack thread (ADR-0044, decision 8). Pass `slackHandoff({ token, signingSecret, channel, names? })` as `liveChannel` in `createChatHandler`, and create your own internal Slack app from the manifest in the README.

- Each request for a person is posted to `channel` (a channel ID, or a function of the bot's ID) as plain text, with the report's fields and the content the bot's `content` allows, within 4,000 characters. With live chat, its metadata carries askdare's encrypted reference, the thread gets the instructions, and the visitor's messages follow in the thread. A bot without live chat gets the same post, one-way.
- Your team replies in the thread, and a ✅ on the request ends the chat. Slack calls `POST <basePath>/handoff/slack`: every request is verified by its signature (HMAC-SHA256 over the raw body, in constant time) and a five-minute window, and a reply counts only in a thread whose request this app posted. Slack's retries are applied once.
- In the request, every line the visitor or the model wrote starts with `>`, so it can't pass for another part of it, and the contact details say they weren't verified.
- The visitor's messages show as a quote under "Visitor", and start with "Visitor:" in notifications, so your team can always tell them from the add-on's own sentences, which never start that way; the instructions in the thread say so. They are plain text with no `link_names` and no unfurling, so a typed `<!channel>` notifies nobody. A person's reply reaches the chat as Markdown (links for http(s) and mailto, mentions as plain text), through the chat's sanitizer. Files get an answer in the thread and aren't forwarded.
- With `names: true` and the `users:read` scope, each person's full name (or, without one, their display name) is read once an hour and shown for bots with `handoff.live.names`.
- A `429` gets one retry after `Retry-After` within the call's ten seconds. It logs only a setup mistake that makes replies do nothing, such as a missing scope, once per Slack error code; its warning and errors carry no token, secret, channel or message text. It has no dependencies.

See [Handoff to a person](https://askdare.vercel.app/docs/handoff#slack).
