---
'@boldare/askdare': patch
---

A message can no longer reach the next user's conversation. When the user changed (`askdare('identify')`) while a request was on its way and its session was refused, the chat sent it again with the new user's session and conversation. Every request now goes out only as the person whose conversation it was made in, or not at all.

- What a signed-in user typed, dictated or attached leaves the message field when they sign out or someone else signs in. An anonymous visitor who signs in keeps it.
- A message sent while the user is changing stays in the field until it's known whose conversation it is.
- The same holds for reply buttons, comments, forms, approvals and dictation, and a new conversation that ends late no longer blanks the next user's chat.
- **When a user's token expires and the page doesn't call `identify`,** the chat no longer goes on anonymously. It keeps the user's conversation, draft and files, sends nothing, and shows the new text `error.signInExpired` ("Your sign-in has expired. Please reload the page."). A fresh token of the same user brings it back; another user's token, or `null`, switches as usual.
