---
'@boldare/askdare': minor
---

A bot can ask for consent before the chat, and the server enforces it (ADR-0050). Off by default. Without the setting nothing changes. This is the server's part. The chat's question comes with the chat's part of the feature.

- `consent` in `defineBot` takes `true` or `{ controller, privacyUrl, version, when, askAgain, record }`. New type `BotConsent`. `when` is `'first-message'`. `askAgain` and `record` default to `true`. `privacyUrl` defaults to `widget.disclosure.privacyUrl`.
- Texts in seven languages: `consent.title`, `consent.text`, `consent.accept`, `consent.decline`, `consent.declined`, `consent.back`, `consent.withdraw`, `consent.withdrawFailed`, `consent.operator` and `error.consent_required`. The built-in text names `consent.controller`, or "The operator of this website". A bot that replaces `consent.title`, `consent.text` or `consent.accept` must set `consent.version`, and a version can't start with `askdare-`. Otherwise `defineBot` throws.
- Until the visitor agreed, `POST /messages`, `/attachments`, `/transcriptions`, `/forms`, `/handoff` and `/feedback` answer `403` with the new error code `consent_required`. An answer to an approval card, `/history`, `/resume`, `/live` and `DELETE /conversation` are never refused.
- `POST /session` takes `locale` and `consent: { text }`, or `consent: null` to withdraw, and answers `consent: { state, text }`. The acceptance is sealed in the access and resume tokens. `ChatConfig` gains `consent: { when, text, privacyUrl? }`.
- Each acceptance is recorded once per conversation as a developer note with the version, the time, the language and a hash of the text, never a name, an IP address or content. `record: false` turns it off.
- `ChatTranscriptReport`, `ChatLeadReport` and `ChatHandoffReport` gain an optional `consent: { version, at, locale, text }`, with `at` in epoch milliseconds.
- For a bot with `consent`, `message.end` brings a resume token after a conversation's first turn too, `POST /forms` and `POST /handoff` may answer with a `resumeToken`, every turn holds the conversation, and a returning visitor may open 30 sessions an hour instead of 12.
- `askdare doctor` warns about a built-in text without `controller` and about a missing privacy link, and notes `record: false`.
