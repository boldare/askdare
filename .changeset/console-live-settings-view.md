---
'@boldare/askdare': minor
---

The admin console's Live view has **Settings**, where the people who answer change each bot's live chat settings (ADR-0057). It shows with `admin.console.live.settings`. Without that option, the Live view looks and works as before.

- For each bot in the user's scope: whether live chat is on, where its chats are answered, the minutes a visitor waits, the minutes before a quiet chat ends, whether visitors see colleagues' names and, for a bot with `handoff.unavailable`, the message while nobody is available. Each field shows the code's value, the saved one and who changed it last and when.
- **Save** stores a bot's changed fields at once. **Use the code's value** drops a saved value. A saved value applies to new requests within 30 seconds.
- If someone saved the bot's settings after they were read, nothing is saved, and the view shows their change first. Your edits stay for the next Save.
- Turning live chat off says what visitors get instead.
- A user whose role is below `settings.role` reads the settings only. A field left out of `settings.fields` shows the code's value, marked "Set in code". A saved value that no longer passes its check is marked as not applied.
- The settings load in a chunk of their own, the first time they open.

No public API changes.
