---
'@boldare/askdare': minor
---

The admin console has a Live view (ADR-0055). It shows for a user who may answer live chats, in an app with `admin.console.live`. Without that option, the console looks and works as before.

- The list shows the waiting, live and missed chats of the user's bots, with the bot, how long ago the visitor asked and who answers. A chat opens with the whole conversation, older parts page by page, and the bot's reason and summary when it asked for a person.
- A reply joins the chat. Enter sends and Shift+Enter breaks the line, up to 4,000 characters. A text that wasn't stored stays in the field, and sending it again stores it once. A second person is asked to confirm before their first message. **End chat** brings the bot back, and **Done** takes a missed chat off the list.
- **Taking chats** tells askdare that someone is there, which `offer: 'open'` needs. It starts off, and lapses three minutes after the tab stops answering. The view says so on return.
- The number of waiting chats shows on the Live tab and in the page's title. After one click, a new chat also plays a short tone and, where the browser allows it, shows a notification while the tab is hidden. Neither quotes the visitor.
- The session is renewed while the console is open, up to `sessionHours`. Drafts stay in the page's memory only, and the view warns in the last 10 minutes of the session.
