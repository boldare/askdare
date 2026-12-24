---
'@boldare/askdare': patch
---

`emailHandoff` marks what askdare didn't write. Every line of the model's summary, of each message and of a form field with more than one line now starts with `>`, so a visitor who types "Bot:" and an answer can't pass it off as the bot's. The contact details say that the visitor typed them and nobody verified them, unless they are only the signed-in user's own address. If your app reads the email's text with a script, check what it expects.
