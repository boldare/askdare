# ADR-0050: Consent before the chat, and chat events that wait for consent to analytics

- **Status:** Proposed. Written on 2026-12-24, one release ahead of 0.11 ("trust"). Waits for the maintainer's answers to "Open questions".
- **Date:** 2026-12-24
- **Related:** [ADR-0004](0004-threat-model.md) (the client is untrusted, tokens, no content in logs), [ADR-0006](0006-support-matrix-and-versioning.md) (public surface), [ADR-0009](0009-visitor-identity.md) (`identify`), [ADR-0022](0022-guardrails-implementation.md) (fixed developer notes), [ADR-0024](0024-conversation-store.md) (conversation stores), [ADR-0030](0030-handoff.md) (handoff), [ADR-0032](0032-admin-store.md) (conversation review), [ADR-0038](0038-tools.md) (approval cards), [ADR-0043](0043-ai-sdk-and-ag-ui-adapters.md) (adapters), [ADR-0044](0044-live-chat.md) (live chat), [ADR-0049](0049-size-budgets.md) (size budgets).
- **Amends, once accepted:** [ADR-0019](0019-compliance-and-guardrails.md), [ADR-0031](0031-forms-and-leads.md) and [ADR-0013](0013-browser-events.md), as listed in decision 10.

**This is not legal advice.** It describes settings and quotes the rules they were designed around. Whether a site needs consent, for what, and in which words is for the operator and their advisers.

## Context

Some operators are told by their lawyers that a visitor must agree before chatting. Others must keep analytics silent until their cookie banner has an answer. The roadmap settles that 0.11 brings a setting for each, both off by default, and what each must do when on. This ADR decides how.

They are **two different consents** and stay apart everywhere, in names, code and docs:
- **Consent to the chat:** the visitor agrees that what they write is processed. askdare asks, the server enforces.
- **Consent to analytics:** the visitor agrees that the page measures them. The page's own banner asks; askdare only waits for the answer.

### What exists today

- **The chat asks for nothing.** `Disclosure` tells the visitor they talk to an AI and links the privacy policy (ADR-0019). A form can have a `consent` field (ADR-0031), whose value goes to `onLead` or `onHandoff` and is not kept.
- **Uploads and dictation run before a conversation exists.** `POST /attachments` and `POST /transcriptions` need only the session's access token, and send the visitor's data to OpenAI. A check tied to the conversation would miss them.
- **No conversation entry is stored in the browser before the first message.** The resume token comes with the first message, and lives 30 days from the latest answer. Only a dismissed launcher greeting leaves a flag before that (ADR-0033).
- **The server's decisions are kept as fixed developer notes** in the conversation (ADR-0022, ADR-0030, ADR-0031, ADR-0044). They work with every store and are deleted with the conversation.
- **Events reach the page as they happen.** The [analytics recipe](../recipe-analytics.md) already lets a site register its listener only after consent.
- **The loader has 120 B left** of its hard 5,632 B budget (5,512 B gzipped at `e363ab64`).

### What the law asks

Read in the primary texts on 2026-12-24.

**Consent to the chat (GDPR)**

| Rule | Source |
| --- | --- |
| Consent is freely given, specific, informed and unambiguous, by a clear affirmative act. Silence, a pre-ticked box or going on with the service is not consent | [GDPR](http://publications.europa.eu/resource/celex/32016R0679) Art. 4(11), recital 32; [EDPB Guidelines 05/2020](https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_202005_consent_en.pdf) §§ 79, 84 |
| The visitor is told at least who the controller is, each purpose, the type of data and the right to withdraw; where relevant, also about automated decisions and the risks of transfers | EDPB 05/2020 § 64 |
| The controller can demonstrate the consent: how and when it was given, and what the visitor was shown. It isn't enough to point at a correctly configured site | GDPR Art. 7(1); EDPB 05/2020 §§ 107, 108 |
| The proof lasts as long as the processing. After it ends, it is kept no longer than strictly necessary for a legal obligation or legal claims, and proving consent must not lead to excessive extra data | EDPB 05/2020 §§ 106, 107 |
| Withdrawing is as easy as giving, in the same interface, and the visitor is told so beforehand | GDPR Art. 7(3); EDPB 05/2020 §§ 113, 114, 116 |
| After withdrawal the processing stops, and data with no other legal basis is deleted | GDPR Art. 17(1)(b); EDPB 05/2020 §§ 117, 119 |
| When the processing changes considerably, new consent is needed. Refreshing it at intervals is recommended | EDPB 05/2020 §§ 110, 111 |

**Consent is one of six legal bases, and often not the right one for a chat.** Data that is necessary to provide the service a person asked for has another basis, and then "consent is not the appropriate lawful basis" (EDPB 05/2020 § 31). A service that is refused without consent to processing it doesn't need raises the presumption that the consent isn't free (GDPR Art. 7(4), recital 43). Telling people that processing rests on consent while relying on something else is "fundamentally unfair", and swapping the basis later isn't allowed (§§ 122, 123). So a gate in front of every chat is not a free extra safeguard. It is right only for a site that has chosen consent as its basis. That supports "off by default", and the docs must say it before they show the setting.

**Consent to analytics (ePrivacy)**
- Storing information on a visitor's device, or reading it from there, needs consent, unless it is strictly necessary for a service the user explicitly requested ([Directive 2002/58/EC](http://publications.europa.eu/resource/celex/02002L0058-20091219) Art. 5(3)).
- This covers more than cookies. Information that a page's script produces and sends to a server falls under it; use that never leaves the device does not. The guidelines don't say when an exemption applies ([EDPB Guidelines 2/2023](https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf), sections 3 and 3.2).
- First-party analytics isn't strictly necessary for the service the user asked for ([WP194](https://ec.europa.eu/justice/article-29/documentation/opinion-recommendation/files/2012/wp194_en.pdf), section 4.3).
- **This may change.** The Council's [negotiating mandate on the Digital Omnibus](https://data.consilium.europa.eu/doc/document/ST-14756-2026-INIT/en/pdf) (14756/26, 21 October 2026) would rewrite Art. 5(3): anonymous audience measurement by the provider would need no consent, and a refusal would bar a new request for at least four months. It is a mandate for negotiations, not law. Nothing here depends on it.

### What is a product choice

The law doesn't decide these; askdare does: that the setting exists and is off, that the server refuses rather than only the chat, when the question comes, what counts as a new version, that the record lives in the conversation, that withdrawing deletes it, and that held events are delivered later rather than dropped.

## Decision

### 1. One setting per bot, off by default

```ts
defineBot({
  consent: true,          // the defaults below
  // or any part of it:
  consent: {
    controller: 'Acme sp. z o.o.',  // named in the built-in text
    privacyUrl: 'https://…',        // default: widget.disclosure.privacyUrl
    version: '2026-12',             // of your own text
    when: 'first-message',          // or 'first-form'
    askAgain: true,                 // a new version asks again
    record: true,                   // a note in the conversation
  },
});
```

- **Without `consent`, nothing changes:** the same tokens, responses and conversation.
- **`consent: true` works as it is:** built-in texts in the seven languages, asked before the first message, asked again for a new version, with a record.
- **The texts are ordinary texts** (`consent.*`), replaced per language through `widget.texts` like any other. The privacy link has its own option because `disclosure: false`, for a site that shows the AI notice itself, leaves no `privacyUrl`.
- **The built-in text names the controller** from `consent.controller`. Without it, it says "The operator of this website", which doesn't identify anyone, so `askdare doctor` warns. It also warns when there is no privacy link. English draft, with the name used once, as the subject, so no language has to inflect it:

  > **Before we start**
  > {controller} uses an AI assistant to answer you. For this, what you write or send here is processed, also by the provider of the AI, and the conversation is stored. Do you agree? You can withdraw your consent at any time below the message field.
  >
  > [I agree] [No, thanks]

- **`first-form` has a text of its own,** since by then the visitor has already chatted: "{controller} will process the details you enter in this form to handle your request. Do you agree?", with the same line on withdrawing.
- **The built-in text can't be complete.** It doesn't know the site's other purposes, recipients or retention. It covers neither explicit consent for special categories of data (GDPR Art. 9(2)(a)) nor children (Art. 8). The docs say so and recommend the site's own text.

### 2. The server refuses with `consent_required`

- **A new error code, `consent_required`, status `403`,** additive within protocol v1, as `live_chat` was. `403` triggers neither the client's retry on `401` nor its reset on `404`.
- **With `when: 'first-message'`, every route that takes something new from the visitor is refused** until they agreed: `/messages`, `/attachments`, `/transcriptions`, `/forms`, `/handoff` and `/feedback`. The check comes right after the access token's, before moderation, limits, storage or any call to OpenAI, with one exception: for a bot with live chat, `/messages` first looks whether a person is writing, so it still answers `live_chat` then.
- **Never refused:** `/session`, `/history`, `/resume` and `DELETE /conversation`, since a visitor must always be able to read and delete what is there; `/live` (decision 6); and an answer to an approval card, which carries no new text and acts on a call already made (ADR-0038). The next message asks.
- **With `when: 'first-form'`, only `/forms` is refused,** for every form, including a handoff's. A bot without forms fails startup. A handoff without a form isn't covered, and the docs say so.
- **The console's playground and `askdare eval` aren't asked:** they start turns without these routes.

### 3. The acceptance is sealed in the session, not stored in the browser

- **Giving it:** `POST /session` takes `consent: { text }`, beside the current access token. For a bot with the setting the chat also sends its language as `locale` with every session, since the server compares texts per language. `text` is the hash of the text the chat shows, which came with its configuration. The server compares it with the hash of the bot's current text in that language, so what is recorded is what was shown. Anything else counts as not given. No new endpoint.
- **The answer** gains `consent: { state: 'given' | 'needed', text }`, only for a bot with the setting, with the hash for the chat's language. When consent is needed and `text` isn't the hash the chat holds, the page is older than the site's text: the chat loads the configuration again past every cache and replaces the text and its hash together before it asks. Without this, an open page would offer the old text, be refused, and ask again without end.
- **The access token carries the acceptance** as an encrypted claim: the version, the server's time, the language, the hash and, for a signed-in visitor, their identity key. It covers uploads and dictation, which run before a conversation exists.
- **Once a conversation has started, the resume token carries it too,** with a flag that says whether its note is stored (decision 4). A session opened with that token takes the acceptance over, so a returning visitor isn't asked again and no message needs a store read. Every route that issues a resume token passes both on, `/resume` included, and takes the later acceptance of the resume token and the access token.
- **Without a conversation, a renewal passes it on for an hour** after it was given. This bounds what another open tab can do after a withdrawal (decision 8). A visitor who agreed and wrote nothing for longer is asked again.
- **A signed-in visitor's own conversation** is found only after the first session names the user. When that session needs consent and the browser holds a resume token for the user, the chat renews once more with it before it asks. A bot with the setting therefore allows a returning visitor 30 sessions an hour instead of 12.
- **Nothing new is written to the browser.** A visitor who agrees and leaves without writing is asked again next time. A refusal is remembered only until the page closes.
- **The client is untrusted:** a script can claim consent as it can click a button. The server vouches that a session agreed to a text at a time, not that a person read it.

### 4. The record is a note in the conversation

- **A fixed developer note** goes in with the message, right before it:

  ```
  [askdare:consent] 2026-12 1798110000 pl 3f9a1c0be2d47a65
  The visitor agreed to the processing described in this version of the consent text.
  ```

  The version, the time in Unix seconds, the language, and the first 16 hex digits of a SHA-256 of the text shown (title, text, buttons, controller and privacy link). No name, IP or content. The time is in the note because OpenAI's store returns none.
- **It is part of the turn's opening,** not an append of its own. For an item store it is stored in the same append as the message, before the model runs; for OpenAI's Conversations it is one more input item of the first request. So it costs no extra request, can't land between a call and its output, and is stored whenever the message is.
- **The resume token says "noted" only after the note is stored.** A new conversation's token reaches the browser before the first request to OpenAI, which can fail; if that token claimed the record, the retry would skip it for good. The flag is set at the end of a turn whose opening was stored, so for these bots `message.end` brings a token after a conversation's first turn too, not only after later ones. A lost connection can therefore leave the same note twice, which is harmless, but never a message without one. An approval's turn writes no note and leaves the flag as it was.
- **`/forms` and `/handoff` write it too** when it isn't there yet, for example in a conversation older than the setting. They store it before anything reaches the team, `onLead` or `onHandoff`, or they fail, and they return a fresh `resumeToken`. A rating needs the acceptance but writes no note; the next message does.
- **It is the operator's job to keep the texts.** The hash identifies the text, and shows when one changed without a new version. The texts are in the site's repository; the docs say to keep old ones.
- **How long:** as long as the conversation. The visitor's deletion, "Start a new conversation" and `chat.sweep` remove the record with what it covers. That fits the rule that proof isn't kept longer than needed, and it means askdare can't prove consent for a conversation that is gone. An operator who needs that keeps it outside askdare (decision 5).
- **`record: false`** writes no note and reports nothing. The question and the refusal stay. The docs say what is lost: the means to demonstrate consent (GDPR Art. 7(1)).

### 5. The record in review and in the hooks

- **The console's review shows it** at the top of the conversation: the version, the time, the language, and whether the hash still matches the current text. Playground conversations say that they aren't asked.
- **It is found by reading back,** not by copying it forward or adding a column to the admin store. The note is usually at the start, and a review reads only the latest page of about 100 items. For a bot with the setting, the console asks for the record in a request of its own, which pages back to the start, up to 1,000 items as live chat does. The review itself (ADR-0032, decision 5) stays as fast as it is. Beyond 1,000 items it says the record is further back.
- **Copies can leave with their proof.** `ChatTranscriptReport`, `ChatLeadReport` and `ChatHandoffReport` get an optional `consent: { version, at, locale, text }`. A site's own hook and `webhookHandoff()` get it as it is. E-mail, Slack, HubSpot and Zendesk write named fields, so each needs a line of its own. There is no new hook.

### 6. Versions, and who is asked again

- **The version is a name the site chooses** (`[A-Za-z0-9][A-Za-z0-9._-]{0,31}`). The built-in texts have their own, `askdare-1`, raised only when their meaning changes, and with a `controller` it ends in a short hash of the name: a new controller asks everyone again. A site's version can't start with `askdare-`.
- **A bot that replaces `consent.title`, `consent.text` or `consent.accept` (or their `first-form` pair) must set `version`,** or startup fails with the reason. A version derived from the text would ask everyone again after a typo is fixed.
- **With `askAgain: true`,** a visitor who agreed to another version is asked at their next message or form. The conversation stays, and the new note marks where the new version starts. With `false`, any earlier version counts, and only new visitors see the new text.
- **An acceptance has no end date of its own.** It lapses 30 days after the last answer, with the resume token. The EDPB recommends refreshing consent at intervals (§ 111); for a visitor who keeps coming back, a new version is the way to do it. That is a product choice.
- **Turning the setting on asks everyone,** including visitors with a stored conversation.
- **A live chat is never interrupted.** While a person is asked or writing, messages go through `/live` and aren't refused. The question comes with the first message to the bot after it ends. Dictation goes through askdare's server, so while consent is needed the microphone is hidden there.
- **During a rolling deploy** two instances can hold different versions, so a visitor may be asked twice.

### 7. Signed-in visitors

- **Signing in during an anonymous chat keeps the acceptance:** the same person in the same browser, whose conversation is adopted too (ADR-0009). It is then bound to that user.
- **Signing out, an expired identity or another user drops it.** One person's consent is never another's.
- **askdare remembers no consent per user.** The same user on another device is asked again, since askdare has no user records.

### 8. Refusing and withdrawing

- **The question takes the place of the message field** (with `first-form`, the form's place, while the message field stays). The greeting, the AI notice and a stored conversation stay visible. The two buttons have equal weight, nothing is pre-ticked, and typing or scrolling never counts as agreement.
- **"No, thanks"** shows `consent.declined` ("Without your consent, this chat can't answer you."), with a way back to the question.
- **A refusal also closes "Talk to a person",** which sends the conversation to the team. The docs tell the site to name another way to reach it in `consent.declined`. That matters for whether the consent is free, and 0.11's "never trapped" has to count the question among the places where a way to a person must be in view.
- **"Withdraw consent and delete this chat" stays under the message field** while an acceptance is in force, whatever `widget.disclosure` says. It is one click, as agreeing was, with no confirmation: the label says what happens.
- **The order matters:** the chat drops the acceptance at once, waits for an answer under way to end without showing it, then deletes the conversation. A visitor who disconnects stops the stream, not the model, so deleting earlier could leave a transcript written after the deletion (ADR-0032, decision 4). Tokens from requests sent before the withdrawal are ignored. `POST /session` with `consent: null` returns an access token and a resume token without it, so a failed deletion can't bring the consent back. If the deletion fails, the chat says so and offers it again. A visitor who closes the page during that wait has withdrawn, but the conversation stays until they delete it or its retention ends.
- **With `first-form`, withdrawing deletes nothing,** and the button says only "Withdraw consent". The consent covered the form, not the chat, and askdare keeps none of the form's values except those marked `toModel`. The next form asks again. `consent.withdrawnForm` says that details already sent are with the operator and may also be in this conversation, and offers to delete it.
- **What withdrawal doesn't reach:** copies that hooks already delivered, as with every deletion today; and other open tabs. A tab without a conversation can start one on the old acceptance for up to an hour and a quarter after it was given (an hour of renewals and the last access token's 15 minutes), and a conversation it starts, or an answer it is still receiving, keeps that acceptance until the visitor withdraws there.
- **Custom chats** use a `Consent` primitive (the question) and `ConsentWithdraw` (the button), or `state.consent` with `actions.giveConsent()`, `declineConsent()` and `withdrawConsent()`. The two adapters offer giving and withdrawing on their transport or agent, with the app's own UI.

### 9. Chat events can wait for consent to analytics

- **`widget.holdEvents`, off by default.** `true` holds every event; a list of types, such as `['message.sent', 'feedback']`, holds only those, so a page can still react to `open`.
- **The page reports its banner's answer,** and askdare never reads the banner itself:
  - script tag: `askdare('analytics', true)` or `askdare('analytics', false)`, also through the queue before the script has loaded;
  - React: `<Root analytics={true | false}>`; undefined means no answer yet.
- **Until the answer,** held events wait in the page's memory, the first 50 at most. `true` delivers them in order and lets later ones through. `false` deletes them and drops later ones until a `true`. Nothing is stored, and leaving the page loses them.
- **Delivered late, they have no time of their own,** so an analytics tool stamps them when they arrive. The docs say so.
- **Where it holds:** in the loader for the script tag, `EmbedRoot` included, and in `Root` for React. The unread badge and the chat itself aren't affected.
- **The script tag must name its bot in `src`** (`?bot=`), as the docs recommend. With `data-bot` alone, or two different IDs, the loader gets a default look that knows no bot's setting, by design (`widget.js` doesn't list the bots), so nothing is held. Holding for everyone there would silence bots that never turned the setting on. The docs say it first thing, and `doctor` repeats it for a bot with the setting.
- **Turning it on can take a day to reach everyone,** since browsers may use a cached loader that long.
- **What it doesn't cover:** server hooks and the admin store, which don't pass through the page.
- **It fits the loader.** A prototype measured 5,601 B gzipped, 89 B more than today and 31 B under the budget. If other work takes that room first, holding needs an ADR on the budget or a second script (ADR-0049).
- **A recipe for common banners** shows the call for a few consent tools, each checked against its own documentation.

### 10. What this amends

- **ADR-0019, decision 1:** the AI notice stays as it is. The consent question joins it and never replaces it: being told about an AI and agreeing to processing are separate.
- **ADR-0019, its principle:** askdare never blocks a visitor unless the operator turned on an option that does. This is such an option.
- **ADR-0031, decision 8:** consent is no longer only a form's field. The field stays, for what a form is for ("contact me about my request"), and the setting covers the chat or the forms as a whole. Neither fills in the other.
- **ADR-0031, decisions 4 and 6:** `/forms` can answer `403 consent_required`, checked before the handle; it can write a consent note before the form's own, and then returns a fresh `resumeToken`; and the lead report gets `consent`.
- **ADR-0013:** events may reach the page late or not at all, when the bot holds them.

ADR-0006 is updated by 0.11's z1 task: `consent` and `widget.holdEvents` in `defineBot`, `Consent`, `ConsentWithdraw`, the state and three actions, `consent.*` texts, `Root`'s `analytics`, `askdare('analytics')`, the error code, the session fields and the report fields.

## Consequences

- **A site whose basis is consent gets a chat that enforces it,** including uploads and dictation, which a banner on the page can't.
- **The setting doesn't make a site compliant,** and turned on without a reason it can make things worse. The docs start with that.
- **Fewer visitors will chat** on a bot with the setting on. That is its price.
- **Small costs:** about 60 tokens per note in later turns, one or two more `/session` requests per visit, and up to ten store reads when a reviewer opens a long conversation, about 20 seconds in the worst case with OpenAI's store.
- **A note from `/forms` or `/handoff` needs two changes to existing guarantees.** It can land while an answer runs, so the turn's list of notes it accepts mid-answer has to include it. And unlike today's form and handoff notes, which are best effort, it must be stored first. OpenAI's store probably refuses it while an answer runs, so then the chat waits for the answer to end before it sends the form.
- **The React entry grows** by a primitive and its look. It has about 1.4 KB of room; more than 1 KiB added needs the maintainer's yes (ADR-0049).
- **The loader is nearly full** after this, which weighs on ADR-0048's WebMCP check.

## Alternatives considered

- **Leave the chat's consent to the page's cookie banner.** It works today: load the script after the banner's answer. It stays the right choice for a site that only cares about scripts and storage, and the docs keep it. But the server can't tell whether anyone agreed, no record is tied to the conversation, and a banner's "accept all" for cookies isn't specific consent to processing what a person writes.
- **Let the page report consent to the chat** (`askdare('consent', true)`). It would spare a second question, but the server would record a claim about a text it never saw.
- **Leave analytics to the site's own listener,** registered after consent. It costs no bytes, stays documented, and is enough for many. The setting adds a rule in one place that a listener added later through a tag manager can't bypass, and keeps the events from before the answer.
- **Drop events instead of holding them.** Simpler, more cautious and 33 B smaller. But the first events, such as `ready` and `open`, usually come before the banner's answer, so reports would miss the start of most chats.
- **Check consent only in the chat's UI.** The client is untrusted, and custom chats would skip it without noticing.
- **An implied yes** ("by writing, you agree"). It isn't consent (EDPB 05/2020 § 84).
- **A checkbox above the message field.** Allowed, but easy to miss, and the refusal then comes after the visitor has typed.
- **Remember the acceptance in `localStorage` or a cookie.** It would save a question for visitors who agree and leave, at the price of a new entry on the device. Cookies are ruled out (ADR-0004).
- **Keep records in the admin store or a table of their own,** outliving the conversation. The admin store is optional and has a shorter retention, and a table would keep a visitor's trace after they deleted the chat.
- **A new `onConsent` hook.** The reports already carry the acceptance with the data it covers; a hook would mostly report people who never wrote.
- **A `consent.text` option** beside `widget.texts`. Two ways to set one text, with a rule for which wins.

## Open questions

Each with the recommendation this ADR is written to:
1. **A bot with the built-in text and no `controller`:** warn in `doctor`, or refuse to start? *Recommended: warn,* so that `consent: true` works as the roadmap asks.
2. **Withdrawing consent to the chat deletes the conversation, in one click?** *Recommended: yes.* Keeping it would need another legal basis, which askdare can't know, and a confirmation would make withdrawing harder than agreeing (EDPB 05/2020 § 114).
3. **Events held before the page's answer:** deliver them after a yes, or drop them? *Recommended: deliver.*
4. **The acceptance in the transcript, lead and handoff reports?** *Recommended: yes.* Otherwise data kept after a deletion loses its proof.
5. **`version` required with an own text?** *Recommended: yes.*

## Not confirmed

- **Whether the resume token's 30 days fit the "strictly necessary" exemption.** WP194 exempts short-lived entries for what the user typed and denies it to persistent logins (sections 3.1 and 3.2). This ADR stores nothing new, but doesn't settle that for what is stored today.
- **National rules and regulators' positions** on chatbots. Only EU texts were read.
- **The exact order OpenAI keeps** for a developer note sent before the visitor's message in one request. The first task checks it with a smoke test.
- **The banners' own APIs,** which the recipe's task checks.
