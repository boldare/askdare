---
'@boldare/askdare': patch
---

**Strangers can no longer use up your team's sign-ins to the admin console.** Every sign-in request counted toward 20 an hour for the whole app, so an outsider could use them up and keep colleagues out, and with live chat in the console, visitors without an answer. Only wrong credentials count now, and a right one still gets in after them. The limit of 5 a minute per IP address stays, and is shared where the app can't read the client IP, so check `trustProxy` for your host.

Also fixed:

- A visitor's delete that runs while `importOnReturn()` or `migrate conversations` copies the conversation holds when your store fails for a moment: deleting the copy is tried again, and a copy that stays is named in the log.
- The words shown while nobody is available (`handoff.unavailable`) count toward the conversation's size, as the model reads them.
- The console says "Someone from the team" for a live chat answered by someone without a name, not "Nobody yet".
- The console's Doctor view and content filter message no longer name OpenAI for a bot on another provider, and the list beside an open conversation keeps its "Review" button in view.
- `askdare doctor` accepts a route that exports the handlers of another module, such as `lib/chat.ts`, and takes `ANTHROPIC_API_KEY` in place of `OPENAI_API_KEY` with a warning, as it does `OPENROUTER_API_KEY`.
