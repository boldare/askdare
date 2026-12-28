---
'@boldare/askdare': minor
---

askdare's own chat acts on `handoff.unavailable` while nobody is available, in the widget, inside a page and with the headless parts.

- `HandoffButton` hides while the server says no person is offered (`hide: true` or `'button'`), and comes back with the next answer that offers one. For such a bot it first appears with an answer that offers a person. If it had focus when it went, the message field gets it.
- `HandoffStatus` shows your `message` in place of the default text, and your `link` as a real link (part `handoff-link`) that opens in a new tab without a referrer. The chat checks the link again and shows none that isn't `https:`, `mailto:` or `tel:`. A form for a message is titled with your `message`. After a reload the chat shows the same words, in the language they were sent in.
- Pressing "Talk to a person" while the handoff's form is open and unsent brings the visitor to that form and sends no request.
- For a bot with `handoff.unavailable`, a press sends the chat's language, so `available`, the words, the form and `onHandoff`'s report get the visitor's language, as a handoff by the model does. Other bots send none, as before.

The public configuration says whether a bot has `handoff.unavailable` and hides its button, never whether anyone is available. The default look shows a handoff's status after the answer's forms.

New: `handoffMessage` and `handoffLink` on `ChatMessage`, `handoffOffered` on `ChatState`, and `handoffUnavailable` on `ChatConfig`.
