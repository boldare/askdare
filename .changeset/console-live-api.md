---
'@boldare/askdare': minor
---

The admin console's API answers live chats (ADR-0055). Its Live view follows in its own change. Without `admin.console.live`, the console behaves as before.

- With `admin.console.live`, a user with its `role` (`reviewer` by default) and a bot with `handoff.live` in their scope can list the live chats, read one from its first message, reply, end it, take a missed chat off the list and say that they take chats. Every request checks the role, and the bot of the conversation itself.
- Such a user's session is renewed while the console is open, up to `sessionHours` (8 by default) from the sign-in. Removing the user, changing their role or bots, or rotating `ADMIN_SECRET` still ends it at the next request. Renewals don't count against the sign-in limits.
- With `admin.console.live`, the console reads `name` from the identity token a user signs in with, cleaned as a live channel's names are, and keeps it in the sealed session. Colleagues see it. The visitor sees it only with the bot's `handoff.live.names`.
- `admin.console.live.onAction` now hears `join`, `reply`, `end` and `done`, with the subject, the bot, the conversation's ID and the time. Never the text.
- A conversation's review in the console shows what the visitor wrote to the team during a live chat.
