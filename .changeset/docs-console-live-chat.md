---
'@boldare/askdare': patch
'@boldare/askdare-upstash': patch
---

The guides explain live chat answered in the admin console (`admin.console.live`).

- `docs/handoff.md` has a section "In the admin console": a setup in ten minutes, one table of the console's options with their defaults and ranges, where each bot's chats open with `answerIn`, how the team hears of a chat, when a person is offered, replying, failures, startup refusals and warnings, and joining a chat nobody asked for. It also has a table of `handoff.live`'s options, the report's `live`, and the live channel's optional `post`.
- `docs/admin.md` has the Live view, a colleague's `name` in the sign-in token, sessions renewed up to `sessionHours`, a reviewer's replies, the list of live chats in the admin store, and each rule a store of your own follows, as a list.
- `docs/costs.md` counts the console's polls and store reads per store. `docs/privacy.md` covers the list of live chats and colleagues' names. `THREAT_MODEL.md` has T60, and `llms.txt` and the agent skill mention `admin.console.live`.
- The Upstash README names the keys of the list of live chats.
