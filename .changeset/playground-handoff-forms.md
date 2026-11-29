---
"@boldare/askdare": patch
---

The admin console's playground now offers a bot's `handoff` and `show_form` tools, as the chat does. A handoff shows what `onHandoff` would have received instead of calling it, a form the bot shows appears read-only (forms are sent from the chat), and neither reaches `onHandoff` or `onLead`. The admin store counts playground handoffs as the console's.
