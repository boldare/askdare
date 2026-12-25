# @boldare/askdare-slack

## 0.1.0

### Minor Changes

- 05970b4: New package `@boldare/askdare-slack`: a live channel for handoff and live chat in a Slack thread (ADR-0044, decision 8). Pass `slackLiveChannel({ token, signingSecret, channel, names?, avatars? })` as `liveChannel` in `createChatHandler`, and create your own internal Slack app from the manifest in the README.
  
  - Each request for a person is posted to `channel` (a channel ID, or a function of the bot's ID) as plain text, with the report's fields and the content the bot's `content` allows, within 4,000 characters. With live chat, its metadata carries askdare's encrypted reference, the thread gets the instructions, and the visitor's messages follow in the thread. A bot without live chat gets the same post, one-way.
  - Your team replies in the thread, and a ✅ on any message of the thread ends the chat. Slack calls `POST <basePath>/handoff/slack`: every request is verified by its signature (HMAC-SHA256 over the raw body, in constant time) and a five-minute window, and a reply counts only in a thread whose request this app posted. Slack's retries are applied once.
  - In the request, every line the visitor or the model wrote starts with `>`, so it can't pass for another part of it, and the contact details say they weren't verified.
  - The visitor's messages show as a quote under "Visitor", and start with "Visitor:" in notifications, so your team can always tell them from the add-on's own sentences, which never start that way; the instructions in the thread say so. They are plain text with no `link_names` and no unfurling, so a typed `<!channel>` notifies nobody. A person's reply keeps its formatting: Slack's bold, italic, strikethrough, code, quotes, lists, line breaks and links (http(s) and mailto) become the Markdown the chat renders, mentions become plain text, and everything else that Markdown or HTML would read shows as typed. It goes through the chat's sanitizer. Files get an answer in the thread and aren't forwarded.
  - With `names: true` and the `users:read` scope, each person's full name (or, without one, their display name) is read once an hour and shown for bots with `handoff.live.names`.
  - With `avatars: true` (default `false`) and the `users:read` scope, each person's Slack picture (its 72 px size) is read with the same `users.info` call and hour as their name and shown next to their replies, for a bot with `handoff.live.names`, in place of their initials. Only pictures on Slack's own servers (`*.slack-edge.com`) are sent; Slack's default Gravatar pictures are left out. The visitor's browser loads the picture from Slack, which then sees the visitor's IP address: turn it on when your privacy notice covers it. A chat in your own page with its own Content Security Policy needs `img-src https://*.slack-edge.com`.
  - A `429` gets one retry after `Retry-After` within the call's ten seconds. It logs only a setup mistake that makes replies do nothing, such as a missing scope, once per Slack error code; its warning and errors carry no token, secret, channel or message text. It has no dependencies.
  
  See [Handoff to a person](https://askdare.vercel.app/docs/handoff#slack).

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0
