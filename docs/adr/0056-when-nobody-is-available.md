# ADR-0056: What the chat does while nobody is available

- **Status:** Accepted on 2026-12-26 by the maintainer, with every recommendation (see "Settled with the maintainer"). Task u1 built decisions 1 to 3 on the server, with the differences in "As built in 0.10-u1". Task u2 built them in askdare's chat, as "As built in 0.10-u2" records. Task u3 built decision 4, as "As built in 0.10-u3" records.
- **Date:** 2026-12-26
- **Amends:** [ADR-0030](0030-handoff.md) (decision 2: when the button and the tool are offered; decision 3, step 3: which form a message is left in; decision 5: the note may carry the site's words; decision 9: the protocol) and [ADR-0044](0044-live-chat.md) (what follows a request that nobody joined).
- **Related:** [ADR-0014](0014-runtime-language.md) (texts), [ADR-0031](0031-forms-and-leads.md) (forms), [ADR-0049](0049-size-budgets.md), [ADR-0054](0054-slack-thread-per-conversation.md) and [ADR-0055](0055-live-chat-from-the-console.md) (options with one default each; who is available in the console).
- **Evidence:** the code of `release/0.10` at `b600f459`, and a test in a real Slack workspace on 2026-12-26. Nothing was prototyped. Numbers marked "estimate" aren't measured.

## Context

A bot's `handoff.available` says whether a person can take a request now: office hours, `slackAvailability()`, or an open console (ADR-0055). Teams differ in what should happen when the answer is no. Today they get this:

| Wish | Today |
| --- | --- |
| Let the visitor leave a message | Yes, with `handoff.form`. The same form serves both cases |
| Say it in the site's own words | Yes, with the texts `handoff.unavailable` and `handoff.unavailableTitle`, per bot and language. Fixed words only |
| A different form for a message than for contact details | No |
| Words that change, such as "We're back at 9:00" | No |
| A link, such as a booking page or a help center | No |
| Not offering a person at all while nobody is there | No. `button: false` and `model: false` are permanent |
| Any of this after a live chat that nobody joined | No. The visitor reads that the team will get back to them "if you left a way to reach you", with no way to leave one |

Two facts from the code shape the answer:

- **The page doesn't know whether anyone is available.** Its public configuration is cached for five minutes and is the same for every visitor. `available()` runs only after a press.
- **A model that loses the tool without a reason can loop.** When it was asked for a person on a step without the tool, a model searched the documents until the token limit ended the turn (`lastStepRule` in `turn/step-offer.ts`).

## Decision

### The setting: options, with one default each

```ts
handoff: {
  form: 'contact',
  live: true,
  available: isOfficeHours,
  unavailable: {
    form: 'message',
    message: { en: 'We answer on weekdays from 9:00.', pl: 'Odpowiadamy w dni robocze od 9:00.' },
    link: { url: 'https://example.com/book', label: { en: 'Book a call', pl: 'Umów rozmowę' } },
  },
}
```

Without `unavailable`, everything stays as it is today. It needs `available`, or a live channel that knows who is there (ADR-0055), and the bot is refused at startup when it has neither.

| Option of `handoff.unavailable` | Default | Other values | What it decides |
| --- | --- | --- | --- |
| `hide` | `false` | `true`, `'button'` | Whether a person is still offered while nobody is available (1) |
| `form` | the bot's `handoff.form` | another form's name, or `false` | Where the visitor leaves a message (2) |
| `message` | the texts of today | words per language, or a function | What the visitor reads (3) |
| `link` | none | a URL with a label, or a function | Where else the visitor can go (3) |
| `afterMissed` | `false` | `true` | Whether the same is offered after a live chat that nobody joined (4) |

**Fixed:**

| What | Why |
| --- | --- |
| The server checks again at every press and call | The page's knowledge can be minutes old, and a client may send anything |
| The visitor gets the form, message and link when that check says no, also with `hide` | A person can leave between the check and the press |
| Words and links come from the site's code, never from the model | A prompt injection could otherwise show its own link in the site's voice |
| A check that throws or takes over two seconds means nobody is available | As today |

### 1. Hiding: the whole offer, or only the button

- **`hide: false`:** the button and the tool stay, and the visitor learns after asking. It is today's behavior, and the only choice that lets every visitor leave a message.
- **`hide: true`:** no button and no tool while nobody is available. It suits a site that offers a person only as live chat.
- **`hide: 'button'`:** no button, but the model keeps the tool. A visitor who asks for a person in words still gets the form, message or link.
- **How the page learns it:** the server says so with each answer, in a new event and in the history. No polling and no extra request. The button appears only after the first answer (ADR-0030), so it is never shown and then taken away at the start.
- **It can be stale until the next answer or reload.** A press then ends with the form, message or link. A button that is missing though someone came back appears with the next answer.
- **No delay for the visitor:** the check starts with the turn and runs beside it. If it isn't done when the model is called, the tool is offered as today, and the call checks again.
- **With `hide: true`, the model is told why the tool is missing,** by a fixed sentence after the instructions, as on a turn's last step. The sentence comes and goes with availability, so the part of the prompt after it is cached anew each time.
- **Only bots with `hide` pay for the extra check,** once a turn. `slackAvailability()` already keeps its answers for a minute.

### 2. Another form for a message

- **`form` names one of the bot's `forms`.** A form for live chat can ask only for a name, and the one for a message for an email and the question.
- **`form: false`** shows no form, for a site that wants contact details only when someone can reply.
- **Its values go where they go today:** to `onLead`, else to `onHandoff` with `available: false`.
- **`doctor` warns** when the form has no required `email` or `phone` field, since nobody could answer the message.
- **A form that is open and unsent is shown again.** Today a second press says "You've already asked for a person", though nothing was sent. The press now brings the visitor to the open form and sends no request. The limits stay as they are, and the model isn't offered the tool a second time.

### 3. Words and a link that can change

- **`message` replaces the text or the form's title.** It is plain text of up to 500 characters: one string, one per language, or a function that gets what `available` gets and returns one of these. The function shares the two seconds of `available`.
- **`link` is `{ url, label }`,** or a function that returns one, or nothing. Only `https:`, `mailto:` and `tel:` are accepted. It opens in a new tab, without a referrer.
- **A function that throws, is late or returns something invalid** is reported to `onError` by name only, and the visitor gets the default text and no link.
- **They are stored with the outcome,** in the conversation's note or the tool's output. So a reload shows the words the visitor read, "We're back at 9:00" included, and the model can repeat them. After a language switch they stay in the language they were sent in.
- **The docs say not to put personal data in them,** because they are stored in the conversation.

### 4. After a live chat that nobody joined

- **`afterMissed: true`** offers the same form, message and link once a request has waited `waitMinutes` and nobody came.
- **A visitor who already left an email** isn't shown the form again.
- **The form's values carry the request's `id`,** so the team can put the two together. `why` gets a new value, `'missed'`.
- **Off by default,** because the team already has the request and a form would ask some visitors twice.

### Interface

| Part | Change |
| --- | --- |
| Public types | `HandoffUnavailable` and `HandoffLink`, listed in ADR-0006 |
| Protocol, additive in version 1 | An event that says whether a person is offered, and the same field in the history. `message` and `link` beside a handoff's state in the event, the history and the answers of `POST /handoff` and `POST /live` |
| React | `HandoffButton` and `HandoffStatus` do it by themselves. A new part, `handoff-link`. No new component |
| Built-in transports | Unchanged |

### Tasks

1. **u1, server:** the option, the check beside the turn, the model's sentence, the stored words, the protocol, `doctor`. After `l2` and `g4`, and before the console's `j2`, which builds on it.
2. **u2, chat:** hiding the button, the message and link, going back to an open form. The state gallery gets each case. After `u1`.
3. **u3, after a missed chat.** After `u2` and `j2`, and before `j6`.

They wait for each other because they change files that the console tasks also change.

## Consequences

- **A site picks between four answers,** message, form, link or nothing, and can combine the first three. A site that sets nothing sees no change.
- **`hide: true` loses messages.** A visitor who would have written gets no sign that a person exists. The docs say so next to the option and recommend a form.
- **`hide` tells every visitor whether the team is there.** Today a press tells them the same.
- **The note is no longer only fixed words.** It can hold the site's own text and link, which come from its code and not from the visitor.
- **The React entry, headless and embed cases grow** by an estimated 300 to 500 bytes each. Task 2 measures it. Over 1 KiB needs the maintainer's yes (ADR-0049).

## Settled with the maintainer

On 2026-12-26, as recommended:

1. **The default is `hide: false`,** so nothing changes for the sites that use 0.9.
2. **`afterMissed` is off by default,** for the reason in decision 4.
3. **It is part of 0.10,** behind `l2`. The console's live chat has the same question and would otherwise answer it on its own.

## Alternatives considered

- **`available()` returns the message and link itself.** One function less, but it mixes the question "is anyone there" with the words, and `slackAvailability()` couldn't be used as it is.
- **A single choice of `'message'`, `'form'`, `'link'` or `'hide'`.** Simpler to explain, but a site often wants a form and a link together.
- **Availability in the public configuration.** It is cached and the same for everyone, while `available()` can depend on the visitor.
- **The page asks every minute.** The button would always be right, at the price of a request a minute per open chat, for a state that a press checks anyway.
- **Showing the button as disabled.** Visitors with a screen reader or a keyboard meet a control that does nothing, and the reason needs a place too.
- **Opening hours as askdare's own setting.** Time zones, holidays and shifts are the site's knowledge. A function of a few lines covers them, and the docs have one.
- **Giving the limit back when a form is shown.** A visitor could then open any number of forms, and the limit would hit them after they have written the message.

## As built in 0.10-u1

Task u1 built decisions 1 to 3 on the server. These differ from the decisions above, or settle what they left open:

- **The names.** The event is `handoff.offer`, `{ messageId, offered }`, sent once per answer right before `message.end`. The history's latest page carries `handoff: { offered }` at its top, from a check made for that read, so each reload of the latest page asks again. Older pages carry none. The turn's check gets the visitor's language, and the history's the bot's own, since a history read doesn't send the visitor's. Both get the verified identity.
- **`POST /handoff` takes an optional `locale`,** checked as `POST /live`'s. It sets the language of the check, the words, the form and the report. Without it, the bot's own language, as in 0.9.
- **The sentence goes at the end of the turn's instructions,** on every step, not in the last step's note. A note on every step would change what comes before the turn's own thinking during a tool loop, which an append-only provider refuses (ADR-0047, decision 3). On such a provider, the sentence's coming and going between turns drops earlier thinking, as any change of instructions does (ADR-0047, decision 3, rule 2).
- **The words never go in an append-only provider's placed notes,** which stay fixed texts (ADR-0047, decision 3). There the model reads them only in the `handoff` tool's output.
- **A function may return nothing** for the default text or no link, without a report. `message` and `link` fail on their own: one that throws, runs late or returns something invalid leaves the other as it is.
- **The tool is decided once per turn,** before its first model call. When the check has answered that nobody is available by then, no step offers the tool, and a `handoff` call that comes anyway, as on an adapter that sends every tool, is answered as not offered without a check. When no further step can follow, such as on the last step, it gets the last-step refusal instead, as any call does there. A check that hasn't answered by then, or found someone, leaves the tool offered all turn, and a call runs the steps of a handoff as without `hide`: past the limits, they check again.
- **The console's playground and eval runs** get no check beside the turn, no event and keep the tool.
- **`doctor` warns** about a form with no required `email` or `phone` field only with `handoff.unavailable`.
- **The AI SDK transport and the AG-UI agent ignore the new fields.** `handoff.offer` maps to nothing, and `data-askdare-handoff` and `askdare.handoff` keep their payloads.
- **`POST /live`'s `message` and `link`** are in its type, schema and browser check, but the server sends them only from u3.
- **A press finds an open form through the latest history page,** read with `POST /history`'s reader. It reads only for a bot with forms, and only when the conversation has a handoff counted, since a form a handoff shows keeps its count. The count lasts 30 days from the first time the server read or took it, which can be the conversation's first answer, so an open form may stop being found before 30 days have passed since it was shown. A conversation whose count has expired takes the steps of a handoff as before. The read ends with the press's request, and then nothing else runs.

## As built in 0.10-u2

Task u2 built decisions 1 to 3 in askdare's own chat: the widget, a chat inside a page, the embed page and the headless parts. These settle what the decisions left open:

- **The names.** `ChatMessage.handoffMessage` and `ChatMessage.handoffLink` hold the site's words for an answer's handoff, as plain text. `ChatState.handoffOffered` is what the server last said with an answer or the latest history page, `undefined` until it says anything and again after a new conversation or a sign-in or sign-out. Loading an older page leaves it alone. A `handoff` event with words sets both fields to what it carries. A `requested` one without words clears them, since a new handoff starts. A final state without words keeps them, so the words a message form showed stay once it is sent.
- **`handoffUnavailable: { hidesButton }` in the public configuration,** beside `handoff: true`, for a bot with the button and `handoff.unavailable`. `hidesButton` is `true` for `hide: true` and `'button'`. Without it, the page couldn't tell a bot that hides its button from one that doesn't, so it would show the button during the first answer and take it away when `handoff.offer: false` came right before `message.end`, which decision 1 rules out. Nor could it send `locale` only for these bots. It holds no availability, form name, message, link or function, for the reasons in "Alternatives considered".
- **When the button shows.** It renders nothing in every case of 0.9, while `handoffOffered` is `false`, and, for a bot with `hidesButton`, while `handoffOffered` is `undefined`. Other bots keep 0.9's timing. It is `aria-disabled` while a turn runs, while a request is under way (the latest answer's handoff is `requested` with no handoff or message form under it), and while the handoff's form is being sent.
- **Focus.** When the button has focus and goes because the server said nobody is offered, the message field takes focus. The button listens to the store, which tells its listeners before React or Preact renders, so it moves focus while the button is still in the page. In every other case focus is left alone.
- **The link** is an `a` (part `handoff-link`) with `target="_blank"` and `rel="noopener noreferrer"`, after the status paragraph and outside its live region. The page checks it again with `isHandoffLink`, and a URL that fails shows no link while the message still shows. A live chat's states show none. When a handoff or message form takes the status's place, the link renders alone.
- **The message** replaces `handoff.unavailable` in the same `status` paragraph, or titles a form for a message. It renders as plain text, with `white-space: pre-line` on the status and a form's title in the default look.
- **The order in the default look:** the forms, then `HandoffStatus`, so the link follows a form for a message. No answer showed a one-way status and a handoff form together before, so no earlier gallery state changed.
- **`locale` on a press** only for a bot with `handoffUnavailable`, as `POST /live` sends it, so `available`, the words, the form and the report get the visitor's language. Other bots send `{ botId, resumeToken }` as in 0.9.
- **The check for an open form is local.** A press first looks for the newest handoff or message form among the loaded messages. Open, it asks that form to focus its first field and sends nothing. Being sent, it sends nothing. Otherwise the press goes to the server, which decides it whatever `handoffOffered` says, and which answers with the open form when that form is on a page not loaded. A `requested` handoff whose form expired can be pressed again.
- **Sizes,** gzipped, against `release/0.10` at `aa42e5ee`: the React entry from 40,969 to 41,454 B (+485), headless from 13,967 to 14,177 B (+210), embed from 14,950 to 15,157 B (+207), the chat app from 51,795 to 52,582 B (+787), and the chat and skin styles from 7,495 and 7,402 to 7,561 and 7,468 B (+66 each). All stay within their budgets, which didn't change.
- **A known limit.** A bot with `hidesButton` shows no button until an answer or the history says a person is offered, so a visitor whose first answer offers nobody sees no button until a later answer offers one. The model's tool, with `'button'`, still takes a request in words.

## As built in 0.10-u3

Task u3 built decision 4, on the server and in askdare's chat. These settle what it left open:

- **Through the history, not `POST /live`.** The route handler was out of bounds for this task, so `POST /live` still sends no `message` or `link`. This replaces u1's line that the server sends them from u3. After a read that moves a chat from `waiting` to `missed`, askdare's chat reads the latest history page once and takes the offer from there. It reads the conversation it shows, with that conversation's resume token as `POST /live` uses it, so a conversation another tab stored since is neither read nor shown. Sending them with `POST /live` is a follow-up once that file is free.
- **An entry of its own.** The offer is an `assistant` message with empty text, right after the message the `missed` notice follows, with the id of its handoff note. With the form for a message it is `requested`, with the form open and the words, then `saved` or `failed` once sent. Without a form it is `unavailable`, with the words. The missed chat's states stay on the answer that asked. Until the visitor's next message, the entry is the latest answer, as in askdare's chat: a press then, and a live chat it opens, show on the entry. So a reload finds that chat on the newest message with a handoff, and the chat reads `POST /live` for it. The entry never gets feedback, `ai`, options, cards or an approval, and output checks never hide it. The history recognizes it by a line on its handoff note, `[askdare:missed-offer]` with the request's `id`, `reason` and `trigger`, and links its form and later notes to it by call ID, in whatever order the notes were stored.
- **The request's facts on the `waiting` note.** For a bot with `afterMissed`, the note gets a line after its sentence: `[askdare:live-request]` with the request's `id`, `locale`, `reason`, `trigger` and whether it carried an `email`. Nothing else: no contact value, identity, summary or visitor text. The first line doesn't change, so a 0.9 server reads the note as before. The line is read strictly: any other key or any failed check reads as no facts, and nothing follows. Every copy of the note keeps them, including the one a long chat writes forward.
- **No offer for a chat opened before the option was on.** Its `waiting` note has no facts.
- **One append.** The offer goes in the same append as the `missed` note, against the same version: the note, the offer's handoff note, and with a form its `shown` note with a call ID the server mints from the chat. A person whose first message lands first makes that append conflict, the state is read again, and nothing is offered. A person whose event comes after it is answered `gone`. On OpenAI's store, which keeps no versions, the race stays open as ADR-0044 accepts, and the end's claim still writes the offer once.
- **The email rule.** A request that carried an email gets no form: the signed-in visitor's verified email, or a non-empty field of type `email` in the handoff form sent with it. With no form, no message and no link, the `missed` note goes alone.
- **The startup refusals.** `defineBot` refuses an `afterMissed` that isn't a boolean, `true` without `handoff.live`, and `true` with nothing to offer: no form for a message, no `message` and no `link`.
- **The request's language, with no identity.** The words are resolved once the end's claim is taken, with `{ bot, locale }` from the facts, since a chat can turn missed without any request from the visitor. `available` is never asked. They add at most two seconds, once, to the request that writes the `missed` note.
- **`missedId`.** The form's handle seals the request's `id` as a claim of its own, re-issued after a reload and on a press while the form is open. A message sent through it goes to `onLead` with `why: 'missed'` and `missedId`, else to `onHandoff` with `available: false`, `missedId` and an `id` of its own, so a receiver that drops duplicates by `id` keeps both reports.
- **No second count.** The message isn't counted as another handoff: the request counted once when it reached `waiting` (ADR-0044, decision 11).
- **Delivery whatever happens since.** A message sent through the offer is always delivered as a message: when `available` says someone is there again, it isn't asked and no chat opens, and a newer live chat going on doesn't hold it back.
- **The configuration flag.** `handoffUnavailable.afterMissed: true` in the public configuration, also for a bot without the button, so the chat knows to read the history after `missed`. Other bots' configuration is unchanged.
- **The announcement.** `Messages` reads the offer's words once through the conversation's announcement, after the missed line: the site's message, else the form's title or the default text. Focus doesn't move, and a reload announces nothing.
- **The email and Slack texts.** A report with `missedId` starts with "A visitor left a message after a live chat nobody joined." and has a line `Handoff ID of the missed chat: <missedId>` after `Handoff ID`. Other reports don't change. HubSpot and Zendesk tickets don't show `missedId` yet.
