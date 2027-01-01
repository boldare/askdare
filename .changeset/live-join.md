---
'@boldare/askdare': minor
---

A person from the team can join a visitor's conversation from the admin console without a request (ADR-0055, decision 8). Off by default.

- `handoff.live.join` in `defineBot` turns it on. It takes `true` or `{ checkSeconds, notice }`. It needs `admin.console.live`, and the route refuses to load when the bot's `handoff.live.answerIn` is `'channel'`. New type `LiveJoin`.
- A review in the console of a conversation active in the last 10 minutes then has Join chat, for a user who may answer that bot. The first message joins, and the bot is silent until the chat ends, as after a request. While the bot is answering, the message goes out right after the answer. A chat that ended or was missed can be joined again. `onAction` hears `join` and `reply`, never the text. A join counts no handoff.
- The visitor's chat looks for a person every `checkSeconds` (15 by default, 5 to 60, or `false` for never) while the page is visible, for 10 minutes after the last message. It shows the joined line and the reply, as after a request. `ChatConfig` gains `liveJoin`.
- `notice` (on by default) adds "People from our team can read this chat and join it." to the AI notice. It is the new text `handoff.joinNotice`, in seven languages. `askdare doctor` warns when it is off, or when `widget.disclosure` is `false`.
- A visitor's read of `POST /live` costs one store read fewer.
