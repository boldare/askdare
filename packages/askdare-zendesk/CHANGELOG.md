# @boldare/askdare-zendesk

## 0.1.0

### Minor Changes

- 4f21755: New package `@boldare/askdare-zendesk`: a handoff transport that turns each request for a person into a Zendesk ticket (ADR-0044, decision 9). Pass `zendeskHandoff({ subdomain, clientId, clientSecret, groupId?, tags? })` as `onHandoff` in `createChatHandler`.
  
  - The visitor is the requester, from the handoff form's `email` and `name` or the signed-in user's. Without an email, the requester is the agent who owns the OAuth client.
  - The subject is fixed text with the bot and the reason. A private note holds the reason, the bot, the language, the IDs, the contact details and the content the bot's `content` option allows. Without a requester, Zendesk renders the note as Markdown, so there the visitor's, the model's and the signed-in user's text is escaped to show as typed. Every line the visitor or the model wrote starts with `>`, so it can't pass for another part of the note. Zendesk's default triggers send the visitor nothing until your team replies publicly.
  - `external_id` is the handoff's `id`. The tags are `askdare` (or your `tags`) and the reason. `group_id` is `groupId`.
  - It signs in with OAuth client credentials, since Zendesk's API tokens stop working on 2027-04-30. It asks for a 30-minute token with the `tickets:write` scope and keeps it in memory until shortly before it expires.
  - Each ticket request sends the handoff's `id` as `Idempotency-Key`, so a retry within two hours returns the first ticket. A `429`, a `5xx` or a network error gets one retry within the handoff's ten seconds. Any other failure throws, so the handoff ends `failed` or `saved`.
  - It logs nothing, and its errors carry no visitor text, client secret or token. It has no dependencies.
  - `npx @boldare/askdare doctor` checks the subdomain, the client and its scope by asking for a token, and creates no ticket.
  
  The README shows how to create the OAuth client with a dedicated agent. See [Handoff to a person](https://askdare.vercel.app/docs/handoff#zendesk).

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
