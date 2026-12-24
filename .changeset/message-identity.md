---
'@boldare/askdare': patch
---

A message can no longer reach the next user's conversation. When the user changed (`askdare('identify')`) while a request was on its way and its session was refused, the chat sent it again with the new user's session and conversation. Every request now goes out only as the person whose conversation it was made in, or not at all.

- What a signed-in user typed, dictated or attached leaves the message field when they sign out or someone else signs in. An anonymous visitor who signs in keeps it.
- A message sent while the user is changing stays in the field until it's known whose conversation it is.
- When a user's token expires, the chat shows the browser's anonymous conversation at once instead of keeping the user's on screen.
