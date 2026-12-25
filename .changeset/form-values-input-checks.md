---
'@boldare/askdare': patch
---

A form's `toModel` values now go through the bot's input checks (`onInput`, then `moderation`) before the model reads them, as a visitor's message does. The model gets a redacted value redacted, and never sees a blocked one; the form still arrives whole at `onLead` or `onHandoff`. Bots without input checks work as before.
