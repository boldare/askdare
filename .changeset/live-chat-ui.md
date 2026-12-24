---
'@boldare/askdare': minor
---

Live chat in the chat window (ADR-0044): once a person is asked, the chat reads their replies and sends the visitor's messages to them, with no change to your code.

- **The chat** reads `POST /live` while a person is asked or writing and the page is visible: every 3 seconds, every 15 after a minute without a reply, at once when the page shows again, and not after the chat ends, starts a new conversation or unmounts. The visitor's messages go to the person with no turn of the bot; one after another so they arrive in order; files stay in the message field for the bot. A message on its way arrives although the visitor leaves the page (`keepalive`).
- **On screen:** a line in the conversation for each change (see the next changeset), the message field's placeholder while nobody has joined (the field grows with it when it takes two lines), and the person's name, or `handoff.person` ("Team"), over each reply, which renders through the answers' Markdown and sanitizer. "Talk to a person" hides while a person is asked or writing. Screen readers hear each reply once, with who wrote it.
- **New in `@boldare/askdare/react`:** `MessageAuthor` (part `author`), `data-author="person"` on `Message`, and `author` and `name` on `useMessage()`. `HandoffStatus` stays a one-way handoff's outcome.
- **Events:** each of the person's replies is a `message.received` with `from: 'person'`, which the launcher's badge counts while the chat is closed.
- Five new texts in every built-in language: `handoff.waiting`, `handoff.live`, `handoff.ended`, `handoff.missed` and `handoff.person`.
