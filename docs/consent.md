# Consent before the chat

**This is not legal advice.** This page describes a setting and the rules it was designed around. Whether your site needs consent, for what, and in which words, is for you and your advisers.

**Consent is often the wrong basis for a chat.** It is one of six legal bases in the GDPR. When processing is necessary for a service the visitor asked for, another basis applies, and then "consent is not the appropriate lawful basis" ([EDPB Guidelines 05/2020](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_202005_consent_en.pdf), § 31). A service that is refused without consent to processing it doesn't need raises the presumption that the consent isn't free (GDPR Art. 7(4)). Telling people that processing rests on consent while you rely on another basis is unfair, and you can't swap the basis later (EDPB 05/2020, §§ 122 and 123). So turn this on only when your site has chosen consent as its basis for the chat. It is off by default ([ADR-0050](adr/0050-consent-settings.md)).

**This page covers the server.** The chat's own question, its buttons and withdrawing from the chat come with the chat's part of this feature. Until then, the built-in chat can't ask, so a bot with `consent` refuses every message it sends.

## Turning it on

```ts
defineBot({
  // …
  consent: true, // the defaults below
  // or any part of it:
  consent: {
    controller: 'Acme Ltd.', // named in the built-in text
    privacyUrl: '/privacy', // default: widget.disclosure.privacyUrl
    version: '2026-12', // of your own text
    when: 'first-message',
    askAgain: true,
    record: true,
  },
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `controller` | none | Who processes what visitors write, 1 to 100 characters. The built-in text names it once, as its subject. Without it, the text says "The operator of this website". |
| `privacyUrl` | `widget.disclosure.privacyUrl` while the AI notice is on | The link under the question: an https URL or a path on your app. It has its own option because `disclosure: false` leaves no link. |
| `version` | the built-in texts' own | The name of your text's version: 1 to 32 letters, digits, `.`, `_` or `-`, starting with a letter or digit. It can't start with `askdare-`. |
| `when` | `'first-message'` | When the server starts refusing: before anything the visitor sends. |
| `askAgain` | `true` | Asks again a visitor who agreed to another version. |
| `record` | `true` | Records each acceptance in the conversation and in the reports. |

`consent: false` is the same as leaving it out. Without the setting, nothing changes: the same tokens, answers and conversations as before.

`askdare doctor` warns when the built-in text has no `controller`, and when the question has no privacy link at all.

## The built-in text

The texts are ordinary [texts](texts.md), `consent.*`, in seven languages. In English:

> **Before we start**
> {controller} uses an AI assistant to answer you. For this, what you write or send here is processed, also by the provider of the AI, and the conversation is stored. Do you agree? You can withdraw your consent at any time below the message field.
>
> [I agree] [No, thanks]

`{controller}` is the `controller` option, or "The operator of this website" in the visitor's language, which identifies nobody. Every language uses the name once, as the subject of the first sentence, so no language has to inflect it.

**The built-in text can't be complete.** It doesn't know your other purposes, recipients or retention. It covers neither explicit consent for special categories of data (GDPR Art. 9(2)(a)) nor consent of children (Art. 8). Write your own where you can: replace `consent.title`, `consent.text` and `consent.accept` in `widget.texts`, for every language or per language. A bot that replaces any of these three must set `version`, or `defineBot` throws.

## What the server refuses

Until the visitor agreed, these routes answer `403` with the error code `consent_required`:

- `POST /messages`, `/attachments` and `/transcriptions`, since files and dictations go to the provider before a conversation exists
- `POST /forms` and `/handoff`
- `POST /feedback`

The check comes right after the session's tokens, before any limit, store read or call to the model's provider. For a bot with live chat, `/messages` first looks whether a person is asked or writing.

Never refused:

- `POST /session`, `/history`, `/resume` and `DELETE /conversation`: a visitor can always read and delete what is there
- `POST /live`, and a message while a person is asked or writing, which answers `live_chat` first
- an answer to an approval card, which acts on a call already made. The next message asks.

The console's playground and `askdare eval` aren't asked. They start turns without these routes, and write no record.

## Versions and asking again

- **The built-in texts have their own version,** `askdare-1`. With a `controller`, it ends in a short hash of the name, so a new controller asks everyone again.
- **Your own text has your `version`.** Raise it when the meaning changes. A version derived from the text would ask everyone again after a typo is fixed, so askdare never derives one.
- **With `askAgain: true`,** a visitor who agreed to another version is refused until they agree again. The conversation stays, and a new record marks where the new version starts. With `false`, any earlier version counts, and only new visitors see the new text.
- **Turning the setting on asks everyone,** visitors with a stored conversation included.
- **An acceptance has no end date of its own.** It lapses with the conversation's handle, 30 days after the last answer.
- **During a rolling deploy,** two instances can hold different versions, so a visitor may be asked twice.

## How an acceptance is kept

- **The chat sends it with `POST /session`** as `consent: { text }`, where `text` is the hash of the question it showed, and `locale` is the chat's language. The server compares it with the hash of the bot's current text in that language. Any other hash counts as nothing. So what is recorded is what was shown. The [protocol](protocol.md#consent) has the details.
- **It is sealed in the session's tokens,** encrypted and bound to the bot and the visitor: the version, the server's time, the language and the hash. Without a conversation, a renewal carries it for an hour after it was given. Once a conversation exists, its handle carries it too, so a returning visitor isn't asked again.
- **Nothing new is stored in the browser.** A visitor who agrees and leaves without writing is asked again next time.
- **A script can claim consent as it can click a button.** The server vouches that a session agreed to a text at a time, not that a person read it ([threat model](../THREAT_MODEL.md), T61).

## Signed-in visitors

- **Signing in during an anonymous chat keeps the acceptance.** It is the same person in the same browser, whose conversation is adopted too ([Identity](identity.md)). From then on it is bound to that user.
- **Signing out, an expired identity or another user drops it.** One person's consent is never another's.
- **askdare remembers no consent per user.** The same user on another device is asked again.
- **A signed-in visitor's page can need two sessions,** so a bot with `consent` allows a returning visitor 30 sessions an hour instead of 12.

## The record

Each acceptance is recorded once per conversation, as a fixed developer note right before the visitor's message:

```
[askdare:consent] 2026-12 1798110000 pl 3f9a1c0be2d47a65
The visitor agreed to the processing described in this version of the consent text.
```

- **What it holds:** the version, the time in Unix seconds, the language, and the first 16 hex digits of a SHA-256 of the text shown (the title, the text, both buttons, the controller and the privacy link). Never a name, an address or content. The history never shows it. The model reads it as stored, except on a provider that checks that a conversation is append-only, such as Claude, which gets no such note.
- **When it is written:** with the visitor's message, in the same request. A form or a request for a person writes it first when the conversation has none yet for this acceptance, for example in a conversation older than the setting, and fails when it can't. A rating writes none.
- **Twice is possible,** after a lost connection. A message without one isn't.
- **How long:** as long as the conversation. The visitor's deletion, "Start a new conversation" and `chat.sweep` remove the record with what it covers. askdare can't show consent for a conversation that is gone: keep what you need outside askdare, from the reports below.
- **Keep your old texts.** The hash tells which text a visitor saw, and shows when one changed without a new version, but only if you still have that text. Keep them in your repository.
- **`record: false`** writes no note and reports nothing. The question and the refusal stay. You lose the means to show that a visitor agreed (GDPR Art. 7(1)), and `askdare doctor` says so.

## In the reports

`ChatTranscriptReport`, `ChatLeadReport` and `ChatHandoffReport` carry an optional `consent` for a bot with `consent` and `record`:

```ts
consent?: {
  version: string; // '2026-12', or the built-in 'askdare-1…'
  at: number; // when the visitor agreed, in epoch milliseconds, like every time in the reports
  locale: string; // the language of the text shown
  text: string; // the text's hash
};
```

So a transcript, a lead or a request for a person that you keep after the conversation is deleted keeps its proof. `webhookHandoff()` sends the whole report, `consent` included. The e-mail, Slack, HubSpot and Zendesk transports write named fields and don't write this one yet.

## Withdrawing

`POST /session` with `consent: null` returns an access token without the acceptance, and, with the conversation's handle, a new handle without it. A chat that withdraws then deletes the conversation with `DELETE /conversation`. A deletion that fails can't bring the consent back.

What withdrawing doesn't reach:

- copies your hooks already delivered, as with every deletion
- other open tabs. A tab without a conversation can start one on the old acceptance for up to 75 minutes after it was given: an hour of renewals and the last access token's 15 minutes.

## The cookie banner instead

A site that only cares about scripts and storage in the browser can keep the chat behind its cookie banner: load the script only after the banner's answer ([Consent banners](privacy.md#consent-banners)). It works today and needs no setting. But the server can't tell whether anyone agreed, no record is tied to the conversation, and a banner's "accept all" for cookies isn't specific consent to processing what a person writes.
