---
'@boldare/askdare': minor
---

A live chat (ADR-0044) now reads like a conversation with a person, after feedback from a first run in Slack:

- **Each change is a line in the conversation, where it happened:** "You asked to talk to a person from our team.", "Anna joined the chat." before the person's first reply, "Anna left the chat. The assistant is back." after the last message, or that nobody could join. Each is a small, muted line across the chat with its time (parts `notice`, with `data-state`, and `notice-time`), in the theme's colours. Screen readers hear new lines once, in order with the replies they came with, and focus never moves. The lines replace the state under the answer that asked: `HandoffStatus` shows a one-way handoff's outcome only.
- **The same lines after a reload:** history messages carry `notices` (`{ state, at, name? }`, the changes after that message), so a reload shows each line once, in the same place. Names show only for a bot with `handoff.live.names`.
- **The notice under the message field** says "You’re chatting with a person from our team." (`handoff.live`) while a person writes, in place of the AI notice (yours too), with `data-state="live"` and the privacy link, and the AI notice comes back when the chat ends.
- **A face for the person:** their initials, a person icon without a name, or their picture when the live channel sends one (`avatar` on `LiveEvent` and on history messages, an `https:` URL on a host the channel lists in its new `avatarOrigins`, only for a bot with `names`). The embed page allows those hosts in its `img-src` for such a bot; the picture loads with no referrer and gives way to the initials if it fails. A chat in your own page with its own Content Security Policy needs them in `img-src` too.
- **New in `@boldare/askdare/react`:** `MessageNotices` (place it inside `MessageList`, after each message), the type `ChatNotice`, and `notices` and `avatar` on `useMessage()`.
- **Texts:** new `handoff.asked`, `handoff.joined`, `handoff.joinedName` and `handoff.endedName` in every built-in language. `handoff.ended` now reads "The chat with our team has ended. The assistant is back."; if you overrode it, check your wording reads well as a line in the conversation.
