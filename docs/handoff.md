# Handoff to a person

A visitor can ask for a person, and the bot can decide on its own that a person should take over. askdare hands each request to your `onHandoff` function, which sends it where your team works, by email, to a webhook, to HubSpot or as a Zendesk ticket, and the person answers the visitor outside the chat, usually by email ([ADR-0030](adr/0030-handoff.md)). From 0.9, a bot can also hand the chat itself to a person, who writes to the visitor in the same window from your team's tool, such as Slack: see [Live chat](#live-chat). From 0.10, your team can answer those live chats in the admin console, with nothing else installed: see [In the admin console](#in-the-admin-console).

| | |
| --- | --- |
| Who can ask | The visitor, with "Talk to a person" in the chat's header, and the model, through a built-in `handoff` tool. Each can be turned off. |
| Where requests go | Your `onHandoff`: `webhookHandoff()`, `emailHandoff()`, `hubspotHandoff()` from `@boldare/askdare-hubspot`, `zendeskHandoff()` from `@boldare/askdare-zendesk` or a function of your own; with live chat, a live channel such as `slackLiveChannel()` from `@boldare/askdare-slack`, the admin console (`admin.console.live`), or both |
| What a request carries | The reason, the bot, the language, the visitor's contact details from a form, and, only if you turn it on, a summary or the conversation's messages |
| What askdare keeps | Nothing of the request. The conversation gets a short note with the outcome and no content of the visitor's. While nobody is available, it also holds your own `message` and `link`. With `admin.console.live`, the admin store keeps an entry per live chat for the console's list, with no text |

## Turn it on

A bot turns handoff on in `defineBot`, and the route says where requests go. Both are needed: a bot with `handoff` and a handler with neither `onHandoff` nor `liveChannel` ([Live chat](#live-chat)) stops the route from loading, since the visitor would be told a request was sent that nobody receives. A bot with `handoff.live` may have `admin.console.live` in place of both ([In the admin console](#in-the-admin-console)).

This setup asks for an email address before the request goes out, and posts each request to a webhook of yours:

```ts
// askdare.config.ts
import { defineBot, defineForm } from '@boldare/askdare';

const contact = defineForm({
  name: 'handoff',
  model: false, // only for handoffs: the model can't show it on its own
  title: 'How can we reach you?',
  fields: [
    { name: 'name', type: 'text', label: 'Name' },
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'What do you need help with?' },
  ],
});

export const bots = [
  defineBot({
    id: 'support',
    model: process.env.ASKDARE_MODEL ?? '',
    instructions: ({ locale }) =>
      `You are the assistant on our website. Answer briefly. Reply in the visitor's language; default to ${locale}. When the visitor wants a person, or you can't help, hand the conversation over. After a handoff, say that a person will reply by email, and keep helping if you can.`,
    forms: [contact],
    handoff: { form: 'handoff' },
  }),
];
```

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler, webhookHandoff } from '@boldare/askdare/next';
import { bots } from '@/askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: webhookHandoff({
    url: process.env.HANDOFF_WEBHOOK_URL ?? '',
    secret: process.env.HANDOFF_WEBHOOK_SECRET ?? '',
  }),
});
```

Generate the signing secret once, and give the same value to the receiver:

```bash
node -e "console.log('whsec_' + require('node:crypto').randomBytes(32).toString('base64'))"
```

```bash
# .env.local
HANDOFF_WEBHOOK_URL=https://support.example.com/api/handoff
HANDOFF_WEBHOOK_SECRET=whsec_…
```

`webhookHandoff()` checks its options when the route loads, so an empty or plain-`http` URL or a malformed secret stops it with a message that says which. Then run the app, open the chat, ask a question, and press the headset button in the chat's header, **Talk to a person**. `npx @boldare/askdare doctor` lists "Handoff is on, and onHandoff receives the requests." for the bot.

`handoff: true` turns it on with every default: the model may hand over, the button shows, no form, always available. To send email instead of posting a webhook, see [Email](#email).

## Who asks for a person

**The visitor,** with the headset button in the chat's header, named **Talk to a person**. It appears once the conversation has its first answer, so every request belongs to a conversation. It also hides while the server says nobody is offered (`unavailable.hide`), and comes back with the next answer that offers a person ([While nobody is available](#while-nobody-is-available)). It runs no model call: the request can't be talked out of, and costs no tokens. `button: false` hides it.

**The model,** with the reserved tool `handoff`. It calls it with one of five fixed reasons, and with `content: 'summary'` or `'transcript'` also a short note for the person (at most 500 characters; longer ones are cut):

| `reason` | When |
| --- | --- |
| `visitor_asked` | The visitor asked for a person. The button always sends this one |
| `cannot_help` | The bot can't answer, for example the knowledge base has nothing on it |
| `complaint` | A complaint |
| `sensitive` | A sensitive topic that a person should handle |
| `sales` | A sales question for the team |

The model never decides where the request goes, who gets it or what else it holds. It isn't offered the tool once the conversation has used up its handoffs, or on the last step of a turn. With `unavailable.hide: true`, it isn't offered the tool for a turn whose check found nobody available before the turn's first model call, and it is told why ([While nobody is available](#while-nobody-is-available)). `model: false` turns the tool off and leaves the button. A bot tool can't be named `handoff`.

Say in your instructions when a person should take over, as in the example above. Once a request is made, the conversation gets a note with its outcome, so the model knows a person was asked and doesn't offer it again.

## What the visitor sees

Each request ends in one of these states. The chat shows it as plain text under the answer it belongs to, and screen readers hear it once.

| State | When | Default text |
| --- | --- | --- |
| `requested` | While askdare checks availability and delivers, or while the form waits | "Connecting you with a person…" (`handoff.connecting`) |
| `sent` | `onHandoff` succeeded | "Done. A person from our team will get back to you by email." (`handoff.sent`), or with the visitor's address, "…at {email}." (`handoff.sentTo`) |
| `saved` | The form went to `onLead` instead, because nobody was available or delivery failed | "We’ve saved your message. A person will reply by email." (`handoff.saved`) |
| `unavailable` | Nobody was available and the bot has no form to leave a message in, or `unavailable.form` is `false` | "Nobody is available right now. Please try again later." (`handoff.unavailable`) |
| `failed` | Delivery failed and nothing saved the request | "We couldn’t reach the team right now. Please try again later." (`handoff.failed`) |
| `limited` | A [limit](#limits) refused it | "You’ve already asked for a person. They’ll get back to you." (`handoff.limited`) |

While nobody is available, your `unavailable.message` replaces the default text of `unavailable`, or the title of the form for a message. Your `unavailable.link` shows under it, as a link that opens in a new tab ([While nobody is available](#while-nobody-is-available)).

When the model handed over, it hears the outcome and writes its answer around it. After a reload, the history shows the outcome again, with your words and link.

The bot keeps answering after a handoff: in a one-way handoff the person answers outside the chat, and the visitor shouldn't be left with nothing until then.

## Options

`handoff` in `defineBot` is `true` or an object. Its type is `HandoffConfig`, from `@boldare/askdare`.

| Option | Type | Default | What it does |
| --- | --- | --- | --- |
| `model` | `boolean` | `true` | The model may call the `handoff` tool. |
| `button` | `boolean` | `true` | The chat shows **Talk to a person**. `model` and `button` can't both be `false`. |
| `form` | `string` | none | The name of a form in the bot's `forms` that collects contact details. See [Contact details](#contact-details). |
| `available` | `(context) => boolean \| Promise<boolean>` | always available | Whether someone can take a request now. See [Office hours](#office-hours). |
| `content` | `'none' \| 'summary' \| 'transcript'` | `'none'` | What of the conversation a request carries. See [What `onHandoff` receives](#what-onhandoff-receives). |
| `limits` | `HandoffLimits` | see [Limits](#limits) | How many requests are accepted. |
| `live` | `boolean \| LiveChatConfig` | off | A live chat with a person in the same window after the request. See [Live chat](#live-chat). |
| `unavailable` | `HandoffUnavailable` | none | What happens while `available` says nobody is there: whether a person is still offered, the form for a message, your words and a link. Needs `available`. See [While nobody is available](#while-nobody-is-available). |

## Contact details

With a `form`, the chat shows that form under the answer, and the request goes out once the visitor sends it. It is an ordinary [form](forms.md), usually with `model: false` so the model can't show it for anything else. The person replies to its `email` field: `emailHandoff()` uses it as the reply address, `hubspotHandoff()` uses it for the contact, and the chat's "sent" text names it.

- **A signed-in visitor whose identity has an email** ([Signed-in visitors](identity.md)) skips the form while someone is available: that email is the reply address.
- **While nobody is available,** the same form, or the one `unavailable.form` names, is shown as a message to leave, also to a signed-in visitor with an email. It is titled with your `unavailable.message`, else "Nobody is available right now. Leave a message and we'll reply by email." (`handoff.unavailableTitle`), and your `unavailable.link` follows it. Its values go to your [`onLead`](forms.md#what-onlead-receives) with `source.kind: 'handoff'`, and the visitor sees `saved`. Without `onLead`, they go to `onHandoff` with `available: false`, so they still reach a person, later.
- **When delivery fails after the form was sent,** the values go to `onLead` the same way (`why: 'failed'`), and the visitor sees `saved`. Only when that fails too, or there is no `onLead`, does the visitor see `failed`.

Without a form, the request carries no way to reach an anonymous visitor. That suits a team that reads the conversation and answers a signed-in user in your own product; most sites want the form.

## Office hours

`available` is your office hours, holiday or on-call check. It gets `{ bot, locale, identity }`, may be async and has two seconds. A throw or a timeout counts as unavailable.

```ts
const isOfficeHours = (): boolean => {
  const now = new Date();
  // Monday to Friday, 9:00 to 17:00 in Warsaw.
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Warsaw',
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const weekday = parts.find((part) => part.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  return !['Sat', 'Sun'].includes(weekday) && hour >= 9 && hour < 17;
};

defineBot({
  // …
  handoff: { form: 'handoff', available: isOfficeHours },
});
```

While nobody is available, a bot with a form takes a message (see above), and one without says so (`unavailable`). `unavailable.form` changes that: it names the form for the message, also for a bot without `form`, and with `false` the bot takes no message and says so. The model's tool stays offered: it hears `unavailable` and tells the visitor. With `unavailable.hide: true`, a turn whose check found nobody before its first model call doesn't offer the tool ([While nobody is available](#while-nobody-is-available)).

### Only while your team is in Slack

`slackAvailability({ token, people })` from [`@boldare/askdare-slack`](../packages/askdare-slack/README.md#only-while-your-team-is-available) returns an `available` function. It counts the bot as available while one of the chosen Slack people is active, asked with Slack's `users.getPresence` (the `users:read` scope), and answers within 1.5 seconds. Combine it with your office hours in one function:

```ts
import { slackAvailability } from '@boldare/askdare-slack';

const teamInSlack = slackAvailability({
  token: process.env.SLACK_BOT_TOKEN ?? '',
  people: ['U0123ABCD', 'U0456EFGH'], // Slack member IDs
});

defineBot({
  // …
  handoff: {
    form: 'handoff',
    live: true,
    available: async (context) => isOfficeHours() && (await teamInSlack(context)),
  },
});
```

It works for one-way requests too. Its options (`doNotDisturb`, `whenUnknown`, `cacheSeconds`), scopes and limits are in the [README](../packages/askdare-slack/README.md#only-while-your-team-is-available).

## While nobody is available

`unavailable` decides what happens while `available` says nobody is there ([ADR-0056](adr/0056-when-nobody-is-available.md)). Without it, nothing changes. It needs `available`, and `defineBot` refuses it otherwise. Its type is `HandoffUnavailable`, from `@boldare/askdare`.

askdare's own chat, in the widget, inside a page and with the headless parts, acts on all of it. With `hide`, its button hides while nobody is offered. Your message replaces the default text or the form's title, and your link shows under it. The model hears your words and can pass them on, and a client of your own reads the same from the [protocol](protocol.md#while-nobody-is-available).

```ts
handoff: {
  form: 'contact',
  available: isOfficeHours,
  unavailable: {
    form: 'message',
    message: { en: 'We answer on weekdays from 9:00.', pl: 'Odpowiadamy w dni robocze od 9:00.' },
    link: { url: 'https://example.com/book', label: { en: 'Book a call', pl: 'Umów rozmowę' } },
  },
},
```

| Option | Default | Values and bounds | What it decides |
| --- | --- | --- | --- |
| `hide` | `false` | `true`, `false` or `'button'` | Whether a person is still offered. `false` keeps today's offer. With `true`, a turn whose check found nobody before its first model call doesn't offer the model the `handoff` tool, and the model is told why with a fixed sentence (below). With `'button'`, the model keeps the tool. With both, each answer says whether a person is offered (below). |
| `form` | the bot's `form` | the name of a form in `forms`, or `false` | Where the visitor leaves a message. Its values go where they go today: to `onLead`, else to `onHandoff` with `available: false`. With `false`, the request ends `unavailable` and doesn't count toward the [limits](#limits). |
| `message` | the texts `handoff.unavailable` and `handoff.unavailableTitle` | plain text, 1 to 500 characters, with line feeds but no other control character. One string, one per language, or a function | Your words in place of the default text, or of the form's title. |
| `link` | none | `{ url, label }`, or a function that returns one. `url`: `https:` (with a host), `mailto:` or `tel:`, without a user name or password, up to 2,048 characters, no whitespace. `label`: plain text on one line, up to 120 characters, one string or one per language | Where else the visitor can go, such as a booking page or a help center. |
| `afterMissed` | `false` | `true` or `false`. `true` needs `handoff.live` and something to offer: the form for a message, `message` or `link` | Whether the same form, message and link are offered once a live chat request has waited `waitMinutes` with nobody joining ([below](#after-a-live-chat-nobody-joined)). |

**`hide: true` loses messages.** A visitor who would have written gets no sign that a person exists. Prefer a form, which every visitor can leave a message in.

**Words and links come from your code, never from the model.** `defineBot` checks static ones. A function gets what `available` gets (`{ bot, locale, identity }`), may be async, and shares `available`'s two seconds. After a missed live chat, it gets the request's language and no identity instead ([below](#after-a-live-chat-nobody-joined)). When it returns `undefined`, the visitor gets the default text or no link. When it throws, runs out of time or returns something invalid, `onError` hears its name and the error's class name only, such as "The handoff.unavailable.message function failed: TypeError.", and the visitor gets the default text or no link. `message` and `link` fail on their own. They are checked again whenever they are read back.

The server checks again at every press of the button and every call of the tool that gets past the limits, whatever the page or the model said. A press or a call that finds nobody available gets the form, the message and the link, also with `hide`. These never call `available`:

- **A press or a call that a [limit](#limits) stops.** It ends `limited`, or answers `429` over the button's own burst limit. So does a second call in the same answer.
- **A press while a person is asked or writing** in a [live chat](#live-chat). It answers with the chat's state.
- **A press while the handoff's form is still open and unsent.** It answers with that form and its words ([Limits](#limits)). askdare's chat sends no such press while that form is the newest one among the messages shown: it brings the visitor to the form.
- **A call of a hidden tool, and a call when no further step can follow,** such as on the turn's last step. It runs nothing (below).

**Whether a person is offered.** For a bot with `hide` (`true` or `'button'`), the server asks `available` beside each answer, with the visitor's language and verified identity, and sends the answer as the [`handoff.offer`](protocol.md#while-nobody-is-available) event right before `message.end`. It never delays the answer's text. The latest page of the history carries the same answer from a check made for that read, with the bot's own language and the visitor's verified identity, since a history read doesn't send the visitor's language. It can be stale until the next answer or reload. Bots without `hide` pay for no extra check.

askdare's chat hides **Talk to a person** while the latest answer or the history says nobody is offered, and shows it again with the next answer that offers a person. Its public configuration says only that the bot has `unavailable`, whether it hides its button, and whether it has `afterMissed` (`handoffUnavailable: { hidesButton, afterMissed }`), never whether anyone is available. A bot with the button gets it, and so does a bot with `afterMissed` without the button. So for a bot with `hide`, the button first shows with an answer that offers a person, never during the first answer, and it is never shown and then taken away. A visitor whose focus was on the button when it went finds it in the message field.

**The model's tool with `hide: true`.** A turn reads its check's answer once, before its first model call, and keeps it for the whole turn:

- **The check has answered that nobody is available.** No step offers the tool, and the fixed sentence follows askdare's other rules in every step's instructions. A `handoff` call that comes anyway, as on a provider that sends every tool on every call, runs nothing: no check, no request, no count, no event. The model hears "Not run: this function isn't available at this point of the turn." When no further step can follow, such as on the turn's last step, every call of that step hears "Not run: no function could be called on the last step of the turn." instead, and the answer ends there, as for any bot.
- **The check is still running, or has found someone.** The tool stays offered for the whole turn, without the sentence. A call runs the steps of a handoff as without `hide`. Past the limits, they check `available` again, so a visitor asking while nobody is there gets the form, the message and the link.

A conversation that has used up its [handoffs](#limits) isn't offered the tool either way. That has nothing to do with `hide`: the sentence doesn't follow, and a call that comes anyway hears `limited`.

The `handoff.offer` event of that answer carries the check's answer, also when it came after the first model call.

**Words are stored with the outcome,** in the conversation's note or the tool's output, so the history carries what was sent, "We're back at 9:00" included, and the model can repeat them. askdare's chat shows the same words, link and form title again after a reload. After a language switch, they stay in the language they were sent in.

**askdare's chat shows them as plain text,** never as Markdown or HTML, with their line feeds. It checks the link again in the page and shows none whose URL isn't `https:`, `mailto:` or `tel:`. The link (part `handoff-link`) sits under the status, outside the part that screen readers hear, and opens in a new tab without a referrer.

`askdare doctor` warns when the form for a message has no required `email` or `phone` field, since nobody could answer the message.

### After a live chat nobody joined

With `afterMissed: true`, a [live chat](#live-chat) request that waited `waitMinutes` with nobody joining is followed by the same form, message and link as a press while nobody is available. It is off by default, because the team already has the request and a form would ask some visitors twice.

```ts
handoff: {
  live: { waitMinutes: 10 },
  available: isOfficeHours,
  unavailable: {
    form: 'message',
    message: { en: 'Nobody could join. Leave us a message.', pl: 'Nikt nie mógł dołączyć. Zostaw wiadomość.' },
    afterMissed: true,
  },
},
```

- **When.** The server stores the offer in the same append as the chat's `missed` note, so the request that finds the chat missed writes both, once. A person whose first message lands first keeps the chat going, and nothing is offered.
- **What.** The form for a message, `message` and `link`, as the bot has them then. A request that carried an email gets no form: a signed-in visitor's verified email, or a non-empty `email` field of the handoff form sent with it. With no form, no message and no link, nothing is offered.
- **The words.** `message` and `link` functions get `{ bot, locale }`: the request's language and no identity, since a chat can turn missed without any request from the visitor. `available` isn't asked. They have two seconds of their own, added to the request that writes the `missed` note, once per attempt to write it.
- **Which chats.** Only those opened while the option was on: the request's facts are stored on its `waiting` note then ([Privacy](#privacy)). A chat opened before has none, and nothing follows it.
- **In askdare's chat,** the offer shows right after the line that says nobody could join, and so does a reload. Its words are read to screen readers once, and focus doesn't move. A press of **Talk to a person** while its form is open brings the visitor to it. Until the visitor writes again, the offer is the latest answer: another press goes to it, and so does a live chat that press opens, also after a reload. If the chat couldn't read the history right after the missed chat, the offer shows only after a reload, and until then a press goes to the answer that asked for a person.
- **The message** goes where a message left while nobody is available goes: to `onLead` with `source.why: 'missed'` and `source.missedId`, else to `onHandoff` with `available: false`, an `id` of its own and `missedId`, the `id` of the request nobody joined. It is delivered also when someone is available again, without asking `available` or opening a chat, and also while a newer live chat goes on. It doesn't count as another handoff.

## Where requests go

`onHandoff` is any function that takes the report and resolves when the request was delivered. It is **awaited**, unlike the other hooks, because its outcome is what the visitor sees, and it has ten seconds. A throw or the deadline means the request failed: the visitor is told (or the message saved), and `onError` receives `internal_error` with the name of the error's class only, never its message, since a receiver's error can quote what it was sent.

askdare ships two transports in `@boldare/askdare/next`. Neither adds a dependency. The add-on `@boldare/askdare-hubspot` adds a third. The add-on `@boldare/askdare-zendesk` creates a Zendesk ticket.

A transport may check itself for [`doctor`](cli.md#doctor), as the two add-ons do: give the function a `diagnose({ signal })` that resolves to a few findings, `{ status: 'ok' | 'warn' | 'fail', title, fix? }`, and delivers nothing. `doctor` shows the first three. The types are `HandoffTransport` and `HandoffCheck`, from `@boldare/askdare/next`. Never put a secret or a visitor's data in a finding.

### Webhook

`webhookHandoff({ url, secret, timeoutMs?, headers? })` posts the report as JSON, signed with [Standard Webhooks](https://www.standardwebhooks.com/) headers, so the receiver can use an existing verifier.

| Option | Default | Notes |
| --- | --- | --- |
| `url` | required | `https:` only; plain `http:` only for `localhost` outside production. No credentials in the URL. Redirects are not followed. |
| `secret` | required | `whsec_` followed by a base64 key of at least 24 bytes. Your own secret, never `CHAT_SECRET`: the receiver holds it too. |
| `timeoutMs` | `4000` | Per attempt, at most 9,000. |
| `headers` | none | Extra headers, such as the receiver's API key. They can't replace the signature headers. |

- **Headers:** `webhook-id` (the report's `id`), `webhook-timestamp` (seconds) and `webhook-signature` (`v1,` and a base64 HMAC-SHA256 of `<id>.<timestamp>.<body>`).
- **Retries:** a network error, a timeout, a `408`, a `429` or a `5xx` gets one retry after 500 ms, within the ten seconds. Any `2xx` is success; anything else is a failure. askdare never reads the answer's body.
- **No queue.** There is no retry after the visitor was told: askdare has no database to keep one in. A receiver that is down for longer gets nothing, and the visitor sees `saved` (with `onLead`) or `failed`. If you need a queue, put it behind your own `onHandoff`.
- **Duplicates are possible:** an attempt that timed out may still have arrived before the retry. Drop them by `webhook-id`.

A receiver in another Next.js app, with nothing but Node.js:

```ts
// app/api/handoff/route.ts, in the app that receives requests
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ChatHandoffReport } from '@boldare/askdare/next';

export async function POST(request: Request): Promise<Response> {
  const id = request.headers.get('webhook-id') ?? '';
  const timestamp = request.headers.get('webhook-timestamp') ?? '';
  const signatures = request.headers.get('webhook-signature') ?? '';
  const body = await request.text();

  const key = Buffer.from((process.env.HANDOFF_WEBHOOK_SECRET ?? '').replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
  const valid = signatures.split(' ').some((entry) => {
    const [version, signature = ''] = entry.split(',');
    const given = Buffer.from(signature, 'base64');
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
  });
  const fresh = Math.abs(Date.now() / 1000 - Number(timestamp)) < 5 * 60;
  if (!valid || !fresh) return new Response(null, { status: 401 });

  const report = JSON.parse(body) as ChatHandoffReport;
  // Your ticket system: create a ticket once per report.id, and reply to report.contact?.email.
  await createTicket(report);
  return new Response(null, { status: 204 });
}
```

Answer quickly, within the four seconds of one attempt: create the ticket, or put the report on a queue of yours, and do the slow work later.

### Email

`emailHandoff({ to, from, send })` writes the report as a plain-text email and hands it to your `send` function, which uses whatever your app already sends mail with: Resend, Postmark, Amazon SES or nodemailer.

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler, emailHandoff } from '@boldare/askdare/next';
import nodemailer from 'nodemailer';
import { bots } from '@/askdare.config';

const transport = nodemailer.createTransport(process.env.SMTP_URL);

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: emailHandoff({
    to: 'support@example.com',
    from: 'chat@example.com',
    send: async ({ to, from, replyTo, subject, text }) => {
      await transport.sendMail({ to: [to].flat(), from, replyTo, subject, text });
    },
  }),
});
```

- **`replyTo`** is the visitor's email, from the form or the signed-in identity, so the person answers the visitor by replying. Without one, the email says the visitor left no address.
- **The subject** is fixed text with the bot and the reason, such as "Handoff request from support: a complaint". Nothing the visitor typed goes into a header, and line breaks are removed from every header as a second guard.
- **The body** lists the reason, who asked, the language and time, the handoff, conversation and visitor IDs (the visitor's is the pseudonym), the signed-in user, the contact details, and the summary and messages when `content` adds them. Your support inbox keeps it all. A message left [after a live chat nobody joined](#after-a-live-chat-nobody-joined) starts with "A visitor left a message after a live chat nobody joined." and names the missed chat's handoff ID on the line after its own. A report that opens a live chat the admin console answers starts with "A visitor is waiting in a live chat now.", then "Answer in the admin console: <url>" when `admin.console.live.url` is set ([In the admin console](#in-the-admin-console)).
- **What askdare didn't write is marked.** Every line of the summary and of a message starts with `>`, and so does every line of a form field with more than one, so a visitor who types "Bot:" and an answer can't pass it off as the bot's. The contact details say that the visitor typed them and nobody verified them, unless they are only the signed-in user's own address.
- **Plain text only.** askdare writes no HTML email, so nothing from the conversation can carry a hidden link or a tracking image.
- **`send` must throw when the email wasn't sent,** or the visitor is told it was.

### HubSpot

`hubspotHandoff({ token, pipeline?, stage?, owner?, legalBasis? })`, from the add-on `@boldare/askdare-hubspot`, turns each request into a HubSpot ticket. It calls HubSpot's API with `fetch` and adds no HubSpot SDK.

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { hubspotHandoff } from '@boldare/askdare-hubspot';
import { bots } from '@/askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: hubspotHandoff({ token: process.env.HUBSPOT_SERVICE_KEY ?? '' }),
});
```

- **The ticket** has a subject with the bot and the reason, such as "Handoff request from support: a complaint". Its description is plain text with the same fields and marks as the email above: the reason, who asked, the IDs, the signed-in user, the contact details, and the summary and messages when `content` adds them. It goes to `pipeline` and `stage` (internal IDs), or to HubSpot's original pipeline (`0`) and its first status (`1`), and to `owner` when set.
- **The contact** is found or created by the visitor's email, and the ticket is associated with it. An existing contact gets nothing but the email, so a visitor who types someone else's address can't change that person's record. Without an email, the ticket has no contact. An account with data privacy settings on, the default in the EU, needs a legal basis for a new contact: set `legalBasis`, or such a visitor's ticket goes without a contact, with the email in its text.
- **One ticket per request.** The request's `id` goes into the ticket property `askdare_handoff_id`, which you create with unique values. HubSpot refuses the same `id` twice, and the add-on takes that refusal as delivered.
- **A `429`** gets one retry after a second. Every other failure throws, within nine seconds, so the visitor sees `failed`, or `saved` with `onLead`.
- **Your team answers by email from HubSpot.** It is one-way: nothing from HubSpot reaches the chat.

The [add-on's README](https://github.com/boldare/askdare/tree/main/packages/askdare-hubspot#readme) says how to create the key and the property and how to check the setup.

### Zendesk

`zendeskHandoff({ subdomain, clientId, clientSecret, groupId?, tags? })` from the add-on [`@boldare/askdare-zendesk`](../packages/askdare-zendesk/README.md) creates a Zendesk ticket per request, and your team answers from Zendesk by email. It has no dependencies.

```bash
npm install @boldare/askdare-zendesk
```

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { zendeskHandoff } from '@boldare/askdare-zendesk';
import { bots } from '@/askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: zendeskHandoff({
    subdomain: process.env.ZENDESK_SUBDOMAIN ?? '', // `acme` for acme.zendesk.com
    clientId: process.env.ZENDESK_CLIENT_ID ?? '',
    clientSecret: process.env.ZENDESK_CLIENT_SECRET ?? '',
    groupId: process.env.ZENDESK_GROUP_ID ? Number(process.env.ZENDESK_GROUP_ID) : undefined,
  }),
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `subdomain` | required | Your Zendesk subdomain only, such as `acme`. Requests go to `https://<subdomain>.zendesk.com` and nowhere else. |
| `clientId`, `clientSecret` | required | A confidential OAuth client, from your app's environment. |
| `groupId` | none | The group the tickets go to. |
| `tags` | `['askdare']` | The tickets' tags. The reason is always added. |

- **The ticket.** The subject is fixed text with the bot and the reason, as in the email. A private note holds what the email's body holds, marked the same way: the reason, the IDs, the contact details and the content `content` allows. `external_id` is the report's `id`.
- **Plain text, escaped where Zendesk renders Markdown.** In live tests, Zendesk showed a note with a requester as plain text, so the add-on escapes nothing there. Without a requester, Zendesk rendered the note as Markdown, so the add-on escapes the Markdown in what the visitor, the model or the signed-in user wrote. Either way a link the visitor typed shows its address. See [What the ticket holds](../packages/askdare-zendesk/README.md#what-the-ticket-holds).
- **The requester** is the visitor, with the `name` and `email` from the form or the signed-in user. Without a valid email, Zendesk makes the OAuth client's agent the requester, and nobody can answer the visitor from the ticket. Give the bot a form with a required `email` field.
- **The visitor hears nothing until your team replies publicly.** The note is private, so Zendesk's default trigger doesn't email it to an address the visitor typed. The team's first public reply is what reaches the visitor.
- **OAuth, not an API token.** Zendesk's API tokens stop working on 2027-04-30. The add-on exchanges the client's credentials for a 30-minute token with the `tickets:write` scope, and keeps it in memory until shortly before it expires. Create the client as a dedicated agent, since tickets are attributed to it and its role bounds the token. See [Create the OAuth client](../packages/askdare-zendesk/README.md#create-the-oauth-client).
- **Retries and the ten seconds.** A network error, a timeout, a `429` or a `5xx` gets one retry, within nine seconds in all. Each ticket request sends the report's `id` as `Idempotency-Key` with the same body, so Zendesk answers a repeat within two hours with the first ticket. Any other failure, such as a `403` or a `422`, throws, and the request ends `failed` or `saved`.
- **Nothing logged.** The add-on's errors hold a status and Zendesk's error code at most, never the secret, the token or the visitor's text.

### Both, or your own

A transport is a function, so combine them in your own:

```ts
const webhook = webhookHandoff({ url: process.env.HANDOFF_WEBHOOK_URL ?? '', secret: process.env.HANDOFF_WEBHOOK_SECRET ?? '' });
const email = emailHandoff({ to: 'support@example.com', from: 'chat@example.com', send });

createChatHandler({
  bots,
  onHandoff: async (report) => {
    await Promise.all([webhook(report), email(report)]);
  },
});
```

If either throws, the visitor sees the request as failed (or saved), though the other may have gone out. A function of your own works the same way: create a ticket in your help desk, post to Slack, page someone on call. Resolve when it was delivered, throw when it wasn't, and never log the report.

## What `onHandoff` receives

`ChatHandoffReport`, from `@boldare/askdare/next`:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Random, the same on every retry: drop duplicates by it. |
| `bot` | `string` | The bot's ID. |
| `locale` | `string` | The chat's language. |
| `createdAt` | `number` | When the request was accepted, in epoch milliseconds. |
| `trigger` | `'model' \| 'visitor'` | The model's tool, or the visitor's button. |
| `reason` | `string` | One of the five [reasons](#who-asks-for-a-person). |
| `visitor` | `string` | The same pseudonym (HMAC) `onUsage`, `onFeedback` and `onTranscript` report. |
| `identity` | `VisitorIdentity` | The signed-in user, verified. Absent for anonymous visitors. |
| `conversationId` | `string` | The conversation in your conversation store, so your code can read it. Never sent to the browser. |
| `available` | `boolean` | `false` for a message left while nobody was available, which reaches `onHandoff` only when the app has no `onLead`. |
| `contact` | `Record<string, string \| boolean>` | The form's values by field name, or `{ email }` from a signed-in identity. Absent without either. |
| `summary` | `string` | The model's note for the person, with `content: 'summary'` or `'transcript'`. Absent for the button, and when the model wrote none. |
| `transcript` | `{ role, text }[]` | The visible messages of the conversation's latest history page, oldest first, with `content: 'transcript'` only: at most 50 messages and 64 KB, the oldest cut first. The same text the chat shows, after output checks. |
| `live` | `{ url?: string }` | Set only in an app with `admin.console.live`, for a bot the console answers, when the request opens a live chat. The chat may still fail to open. `url` is `admin.console.live.url`. A bot with `answerIn: 'channel'` gets no `live`. See [In the admin console](#in-the-admin-console). |
| `missedId` | `string` | Only on a message left [after a live chat nobody joined](#after-a-live-chat-nobody-joined): the `id` of that chat's request, so the team can put the two together. The message's own `id` differs. |
| `consent` | `{ version, at, locale, text }` | The visitor's acceptance that covers the request, for a bot with [`consent`](consent.md) and `record`: the text's version, when they agreed in epoch milliseconds, the language and the text's hash. Absent otherwise. `webhookHandoff()` sends it with the rest of the report. |

What `content` adds:

| `content` | The request carries |
| --- | --- |
| `'none'` (default) | Nothing from the conversation: the reason, the contact details and the IDs. The person reads the conversation through `conversationId`, or asks the visitor |
| `'summary'` | Also the model's short note, when the model handed over |
| `'transcript'` | Also the visible messages: what the visitor wrote and the answers they saw |

Contact details are in every report: the visitor typed them for this purpose. Message content is there only when you choose `summary` or `transcript`, as with [`onTranscript`](route-handler.md#ontranscript).

## Limits

A handoff reaches a person, so it costs someone's time and has its own budget, counted in the same store as the other [limits](route-handler.md#handler-limits):

| Limit | Default | Range |
| --- | --- | --- |
| `perConversation` | 1 | 1 to 10. A second request in the conversation ends as `limited`. While the handoff's form is still open and unsent, a press answers with that form instead: no new request, and no limit taken. askdare's chat doesn't even send it while that form is the newest one among the messages shown: it brings the visitor to the form. It finds the form only for a bot with forms, and while the conversation's handoff count lasts: 30 days from the first time the server read or took that count, which can be the conversation's first answer. So it may stop finding an open form before 30 days have passed since the form was shown. A press then takes the steps of a handoff again. |
| `perVisitorPerDay` | 3 | 1 to 100, per visitor or signed-in user per UTC day, and the same per IP address. |
| `perBotPerDay` | 100 | Up to 1,000,000 for the bot per UTC day. When it runs out, `onError` hears once that day, and every request ends as `limited`. |

```ts
handoff: { form: 'handoff', limits: { perVisitorPerDay: 2, perBotPerDay: 50 } },
```

A request counts when it is accepted, before delivery, and a failed delivery stays counted. One that ends as `unavailable` doesn't count: nobody was asked, so the visitor can ask again once someone is there. Besides these, the button's endpoint allows 5 requests a minute per visitor and answers `429` above that. The human check, same-origin and token checks apply as to every request.

## Privacy

What leaves your app, and where:

- **To your `onHandoff`:** the report above. Contact details always, and message content only with `content: 'summary'` or `'transcript'`. From there it goes where your transport sends it: your webhook's receiver, your mail provider and the inboxes in `to`, your HubSpot account, or your Zendesk account. Name them in your privacy notice.
- **To the model:** with the model's tool on, the `handoff` call and its result, which are stored in the conversation like every tool call, including the summary when there is one. With `unavailable`, the result and the note hold your `message` and `link`. The form's values never go to the model unless you mark a field `toModel` ([Forms](forms.md#what-the-model-sees)).

What askdare keeps:

- **No request.** The report passes from the request to `onHandoff` and is gone. askdare never logs it.
- **A note in the conversation,** `[askdare:handoff]` with the state and a fixed sentence, no content of the visitor's. While nobody is available, and after a live chat nobody joined with `afterMissed`, it also holds your `message` and `link`, so don't put personal data in them. It lives wherever the conversation does, and is deleted with it.
- **With `afterMissed`, a live chat's `waiting` note** also holds its request's facts: its handoff ID, language, reason and trigger, and whether it carried an email. Never the email itself, an identity, a summary or anything the visitor wrote. The offer after a missed chat names that handoff ID again. The model reads both lines where notes reach it as stored, as in OpenAI's conversations. A provider that checks that a conversation is append-only gets fixed sentences instead.
- **Counters** for the limits, with visitor IDs and IP addresses in their names, as for every [rate limit](privacy.md#ip-addresses).
- **With an [admin store](admin.md),** a daily count per bot of handoffs by state. No conversation, visitor, reason or contact details.
- **With `admin.console.live`,** an entry per live chat on the console's list, in the admin store: the bot, the conversation's ID, the target, the state, two times and the name of the colleague who answers. No text and no visitor's name ([Privacy](privacy.md#admin-store)).

See [Privacy](privacy.md#handoffs-and-leads) for the list to put in your notice.

## Costs

- **The visitor's button runs no model call.**
- **The `handoff` tool's definition is input on every model call** of a bot with `model: true`: a few hundred tokens, in the stable part of the prompt, so mostly billed as cached input after the first message.
- **A model's handoff** costs one more model call when the model writes its answer after the tool's result, as for any tool.

## Live chat

With `handoff.live`, the request opens a live chat in your team's tool, such as a Slack thread, or in the admin console, and a person can answer the visitor in the same window ([ADR-0044](adr/0044-live-chat.md)). The bot is silent from the moment the request reaches the team until the chat ends: two voices in one chat confuse visitors.

```ts
// askdare.config.ts
defineBot({
  id: 'support',
  // …
  handoff: {
    form: 'handoff',
    content: 'summary', // what the person sees when the thread opens
    limits: { perConversation: 2 }, // so a visitor whose chat was missed can ask again later
    live: {
      waitMinutes: 10, // 1–120: nobody joined → missed
      idleMinutes: 30, // 1–240: nobody wrote → ended
      names: false, // true shows the person's full name instead of "Team"
      limits: { perMinute: 10, perConversation: 200 }, // the visitor's live messages
    },
  },
});
```

```ts
// app/api/chat/[...path]/route.ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  // A LiveChannel: slackLiveChannel() from @boldare/askdare-slack (below), or your own.
  liveChannel: helpdeskChannel,
});
```

`live: true` takes the defaults. A bot with `live` needs a `liveChannel` or `admin.console.live` ([In the admin console](#in-the-admin-console)). With neither, the route doesn't load, as for a bot with handoff and no `onHandoff`. One live channel serves every bot of the handler; a bot without `live` keeps using `onHandoff` when it is set, and the live channel's one-way post otherwise, so `liveChannel` alone covers one-way bots too.

`handoff.live` is `true` or an object. Its type is `LiveChatConfig`, from `@boldare/askdare`:

| Option | Default | Range | What it decides |
| --- | --- | --- | --- |
| `waitMinutes` | 10 | 1 to 120 | How long a request waits for a person before it is `missed` |
| `idleMinutes` | 30 | 1 to 240 | How long a chat may go without a message before it is `ended` |
| `names` | `false` | `true` or `false` | Whether the visitor sees the person's name, else "Team" (`handoff.person`) |
| `limits` | `{ perMinute: 10, perConversation: 200 }` | `perMinute` 1 to 60, `perConversation` 1 to 10,000 | The visitor's live messages ([While a person is asked or writing](#while-a-person-is-asked-or-writing)) |
| `wholeConversation` | `false` | `true` or `{ maxMessages, maxCharacters }` | The earlier messages in the channel's thread ([The whole conversation](#the-whole-conversation)) |
| `answerIn` | `'both'` | `'both'`, `'channel'` or `'console'` | Where a new chat opens ([Slack, the console or both](#slack-the-console-or-both)) |
| `join` | `false` | `true` or `{ checkSeconds, notice }`. `checkSeconds` 5 to 60 or `false`, default 15. `notice` default `true` | Whether colleagues may join from the console though nobody asked ([Joining a chat nobody asked for](#joining-a-chat-nobody-asked-for)) |

`join.checkSeconds` is how often the visitor's page looks for a colleague who joined. It isn't `admin.console.live.checkSeconds`, which is how often the console looks for chats and messages (3 to 15, default 5).

### The states

| State | What happened | The bot | The line in the conversation |
| --- | --- | --- | --- |
| `waiting` | The request reached the live channel; nobody has written yet. Counted once as a delivered handoff. | Silent | "You asked to talk to a person from our team." (`handoff.asked`). The message field says "Waiting for a person to join. You can write to them here." (`handoff.waiting`) |
| `live` | A person wrote in the conversation. | Silent | "Anna joined the chat." (`handoff.joinedName`, with `names`), else "A person from our team joined the chat." (`handoff.joined`). The notice under the message field says "You’re chatting with a person from our team." (`handoff.live`) |
| `ended` | The person ended it in their tool, or nobody wrote for `idleMinutes`. | Answers again | "Anna left the chat. The assistant is back." (`handoff.endedName`, with `names`), else "The chat with our team has ended. The assistant is back." (`handoff.ended`) |
| `missed` | Nobody wrote within `waitMinutes`. The request stays in the team's tool, as a one-way request would. With `unavailable.afterMissed`, the bot's form, message and link follow ([After a live chat nobody joined](#after-a-live-chat-nobody-joined)). | Answers again | "Nobody could join right now. The team has your request and will get back to you if you left a way to reach you." (`handoff.missed`), then the offer, with `afterMissed` |

Each change is a line in the conversation, where it happened: a small, muted line across the chat with its time (`notice`), after the message it followed. A person joining comes before their first reply, the end after the last message of the chat. The lines are kept in the conversation's history (`notices` on the message before them), so a reload shows the same lines in the same places, once each. Screen readers hear each new line once, in order with the replies it came with, and focus never moves. The name in a line is the person who wrote first (joined) or last (left), only for a bot with `names`; an idle timeout reads as the person leaving too. A one-way request's outcome still shows under the answer that asked (`HandoffStatus`), which shows nothing for these four states.

If the channel can't open the chat, the request ends as `saved` (with `onLead` and a form) or `failed`, as a one-way handoff does. A bot the admin console answers too opens for the console alone while someone takes chats ([When something fails](#when-something-fails)). The timeouts need no scheduler: the server checks them whenever it reads the state, on `POST /live`, `POST /messages`, `POST /history` and every inbound event, and then tells the channel why the chat ended. A visitor ends a chat by starting a new conversation; the old one ends at its idle timeout.

### While a person is asked or writing

- **The visitor's messages** go to the team through `POST /live`, with no model call: they cost no tokens and no bot budget. They have their own limits: `limits.perMinute` per visitor or signed-in user and the same per IP, `limits.perConversation` for the whole chat, and the bot's `maxInputChars`. Over a limit, the chat shows the usual "Too many messages" error.
- **Their order** is the visitor's: the chat shows each message at once and sends it when the one before it was answered, delivered or not, or after 15 seconds without an answer. A visitor who leaves the page doesn't wait: what is left goes at once, and may then arrive out of order. Your own client must send one at a time too ([Protocol](protocol.md#post-live)).
- **Reads** are limited to 60 a minute per visitor and 600 per IP address. A chat reads 20 times a minute at most, so an office behind one address can have 30 busy live chats open at once, and about 150 quiet ones.
- **The bot's input checks** ([Guardrails](guardrails.md)) run on each of these messages before it is sent or stored: `onInput`, then moderation, with the same deadline and failures as in a turn. A redacted message reaches the team and the conversation redacted. A blocked one reaches neither: the visitor sees your explanation, and the message goes back to the message field. A visitor who leaves the page during the check still gets the message delivered. A bot without input checks makes no extra call.
- **`POST /messages`** answers `409` with the code `live_chat`, so an old client gets an error instead of a model answer.
- **A person's messages** are stored in the conversation as assistant messages after a note, `[askdare:live] person <time>`, so history, reloads, the console and the model after the chat all see them. History marks them `author: 'person'`; they have no rating, sources or options. With `names: true` they carry the person's full name (or their display name without one), kept as plain text of up to 64 characters.
- **The chat reads them** by polling `POST /live` while the page is visible ([Protocol](protocol.md#post-live)): every 3 seconds, and every 15 seconds after 20 reads in a row brought nothing. It pauses while the page is hidden, reads at once when it shows again, and stops when the chat ends, when the visitor starts a new conversation or when the chat unmounts. For a bot with `handoff.live.join`, it also reads before any chat, so that it notices a colleague who joined from the console though nobody asked: every `join.checkSeconds` (15 by default) while the page is visible and no answer streams, for 10 minutes after the last message, and once at once when the page shows again. With `checkSeconds: false` it doesn't, and learns of the colleague with the visitor's next message or a reload. Each read is one page of your conversation store, so every shared store works across instances; the in-memory store serves one instance only. Use a shared limits store too (Upstash), so an inbound event is applied once across instances.
- **In the chat window:** the message field says `handoff.waiting` while nobody has joined, and "Talk to a person" is hidden. While a person writes, the notice under the message field says `handoff.live` in place of the AI notice (yours, if you set your own), keeps the privacy link, and turns back when the chat ends. Each of the person's replies shows once, after a reload too, with their name (`names: true`) or `handoff.person` ("Team") over it, and their face: their initials, a person icon without a name, or the picture the channel sends (below). In a look with `avatar: 'none'` neither the bot nor the person has one. By default the live chat's messages show when they were written, from the request on, with a separator per day unless every message is from today (`widget.times`, [Configuration](configuration.md#widget)). A reply goes through the same Markdown renderer and sanitizer as the bot's answers. Screen readers hear each reply once, with who wrote it, and focus never moves. Files the visitor attached stay in the message field for the bot: a person gets text only. A message sent just after the chat ended (before the next read showed it) goes to the bot instead, and the bot answers it; a message that couldn't reach the person for another reason leaves the conversation and goes back to the message field, before anything typed meanwhile, with the error over it.
- **On the page,** each reply is a `message.received` event with `from: 'person'` ([Events](events.md)), and the launcher's badge counts it while the chat is closed.
- **After the chat,** the model reads what was said, between the notes, and is told not to repeat it.
- **Pictures:** a channel may send the `https:` address of the person's picture with their message (`avatar`, such as Slack's with `avatars: true`). The chat shows it only for a bot with `names`, as a picture identifies the person as a name does, and only from the hosts the channel lists in `avatarOrigins`, which the embed page's Content Security Policy allows in `img-src` for such a bot; other addresses are dropped. It loads with no referrer, and gives way to the initials if it fails. **The visitor's browser fetches it from the vendor**, which sees the visitor's IP address: say so in your privacy notice. A chat you render yourself on a page with its own CSP needs those hosts in its `img-src` ([React](react.md#content-security-policy)).
- **One at a time:** for a bot with live chat, each answer holds its conversation, and so do the button and the handoff form while they open a chat, so a chat never opens under an answer that is still on its way. Pressed meanwhile, they answer `429` with `rate_limited`; the visitor asks again once the answer has ended.
- **Long chats:** every 200 items or so, a message carries a copy of the chat's state note, so the server finds the state in one read however long the chat runs. If it ever can't (1,000 items back with no state note), it takes the chat as going on: the bot stays silent until the person writes again or the chat is quiet for `idleMinutes`.

### The whole conversation

The request carries what fits. With `content: 'transcript'`, that is the conversation's latest messages, up to 50 and 64 KB, and Slack's request keeps within 4,000 characters by leaving the oldest out. With `handoff.live.wholeConversation`, the person who joins can read the conversation from its first message. The request stays as it is, and the earlier messages follow in its thread, oldest first, up to the first message the request shows. Nothing is posted twice.

```ts
// askdare.config.ts
defineBot({
  id: 'support',
  // …
  handoff: {
    content: 'transcript', // required: the setting never widens what the content level allows
    live: {
      wholeConversation: true, // or { maxMessages: 200, maxCharacters: 100_000 }
    },
  },
});
```

| Option | Default | Range | What it does |
| --- | --- | --- | --- |
| `wholeConversation` | `false` | `true`, `false` or an object | Posts the earlier messages in the request's thread. `true` and `{}` take the defaults below. |
| `wholeConversation.maxMessages` | 200 | 1 to 1,000 | Messages at most. |
| `wholeConversation.maxCharacters` | 100,000 | 4,000 to 400,000 | Characters at most over the messages' text, in UTF-16 code units (JavaScript's `length`). |

- **It needs `handoff.content: 'transcript'`.** With `'summary'` or the default `'none'`, the bot is refused at startup. It also needs a live channel with `earlier()`, such as `slackLiveChannel()`: a channel without it stops the route from loading.
- **What the thread shows:** every visible message, as the conversation's history shows it after the output checks. That is the visitor's messages, the bot's, and a person's from an earlier live chat, marked as the team's. Notes, tool calls and form values never appear. A message the visitor sends once the chat is open isn't among them: it reaches the thread as a live message.
- **How limits count:** back from the newest message the request carries, the request's own messages included. At the first message that would pass a limit, that message and every older one are left out, and the thread's first post says how many. The reading stops after 50 history pages, about 5,000 stored items. The thread then says that more than that many were left out.
- **In the background:** the posting starts once the chat is open and never delays the visitor's answer or the request. It only reads the conversation. It stops when the chat ends, when the conversation is deleted, or after **150 seconds**, counted from its start, reading included. If a post fails, the conversation can't be read, or the 150 seconds run out while the posts go out, the thread says that earlier messages are missing. If they run out while askdare still reads the conversation, nothing is posted. A failed read of an older page doesn't stop it: what was read is posted, and the thread says that more messages were left out. Each failure reaches `onError` by the error's class name only.
- **Keep the route's `maxDuration` at least the bot's `turnTimeoutMs` plus 160 seconds.** With the default 120 seconds, that is 280, within the usual 300 ([Deployment](deployment.md)). A chat the model opens starts posting after its turn ends. A host that stops the function sooner cuts the thread off without its last line.
- **Slack's pace:** Slack takes about one message a second per channel, so the add-on posts about one post of up to 4,000 characters a second. 100,000 characters take about 26 posts. The visitor's messages and other chats in the channel share that pace. The visitor's new messages and the team's replies can land between the earlier posts, and each earlier post opens with a line of its own, such as "Earlier in this conversation (2 of 5):", so they read apart.
- **Privacy:** the earlier messages go to your team's tool and stay there under its retention. Deleting the conversation in askdare doesn't delete them there ([Privacy](privacy.md#live-chat)).

### Slack

`slackLiveChannel({ token, signingSecret, channel, names?, avatars? })` from the add-on [`@boldare/askdare-slack`](../packages/askdare-slack/README.md) is the live channel for a team on Slack. Each request opens a thread in a channel, your team replies to the visitor in the thread, and a ✅ reaction on any message of the thread ends the chat ([ADR-0044](adr/0044-live-chat.md), decision 8). It has no dependencies and no Slack SDK.

```bash
npm install @boldare/askdare-slack
```

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { slackLiveChannel } from '@boldare/askdare-slack';
import { bots } from '@/askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  liveChannel: slackLiveChannel({
    token: process.env.SLACK_BOT_TOKEN ?? '', // the bot token, xoxb-…
    signingSecret: process.env.SLACK_SIGNING_SECRET ?? '',
    channel: process.env.SLACK_HANDOFF_CHANNEL ?? '', // a channel ID, or (bot) => channel ID
  }),
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `token` | required | The Slack app's bot token (`xoxb-…`). |
| `signingSecret` | required | The app's signing secret, which verifies Slack's requests. |
| `channel` | required | A channel ID such as `C0123456789`, or a function of the bot's ID for a channel per bot. Invite the app to it. |
| `names` | `false` | Reads people's full names (else display names) with `users:read`, shown for a bot with `handoff.live.names`. |
| `avatars` | `false` | Reads people's Slack pictures with the same call, shown for a bot with `handoff.live.names` in place of their initials. Visitors' browsers then load them from Slack (`*.slack-edge.com`): see the [README](../packages/askdare-slack/README.md#pictures). |

- **Only while your team is available:** `slackAvailability({ token, people })` from the same add-on is a bot's `handoff.available`. While none of the chosen people is active in Slack, the chat offers the form or says `unavailable` ([Only while your team is in Slack](#only-while-your-team-is-in-slack)).
- **Your own Slack app,** created from the manifest in the [add-on's README](../packages/askdare-slack/README.md#set-up-slack): the scopes `chat:write`, `channels:history` (or `groups:history` for a private channel) and `reactions:read`, plus `users:read` only with `names`, `avatars` or `slackAvailability`, and `dnd:read` only with its `doNotDisturb: 'unavailable'`, the events `message.channels` (or `message.groups`) and `reaction_added`, the Request URL `<basePath>/handoff/slack`, verified in the app's settings once the deployment has the signing secret, and Socket Mode off.
- **The request** is plain text with the report's fields and the content the bot allows, marked as in the [email](#email), without the conversation's ID; its metadata carries the encrypted reference. The instructions follow in the thread. A bot without `live` gets the same post, one-way, with a line saying replies there don't reach the visitor.
- **A post that starts with "Visitor" is the visitor's, to its end.** Their words are a quote under that label, and the notification is one line that starts with "Visitor:". If Slack refuses the quote, that line is the post. The add-on's own sentences (the instructions, the closing line) never start that way, so your team can tell them apart whatever the visitor types; the instructions say so in the thread.
- **Both ways, inert:** a typed `<!channel>` or link in the visitor's text stays text and notifies nobody. A person's reply becomes Markdown (`<url|label>` a link, mentions plain text) for the chat's sanitizer. Files get an answer in the thread and aren't forwarded; edits and deletions are ignored.
- **Verified:** Slack's signature (HMAC-SHA256 over the raw body, constant-time) and a five-minute window on every request; a reply counts only in a thread whose request this app posted. The add-on logs only a setup mistake, once per Slack error code and with no message text: one that makes replies do nothing, such as a missing scope, and one that keeps `slackAvailability` from reading Slack, with no token or member ID.
- **The whole conversation:** for a bot with `handoff.live.wholeConversation`, the earlier messages follow in the request's thread after the instructions, at about one post a second. Each post opens with a line of its own, and every message in it is escaped and quoted under Visitor, Bot or Team, as in the request ([The whole conversation](#the-whole-conversation)). No new Slack scope is needed.
- **Within Slack's limits:** one `conversations.history` read per thread and instance to find a reply's chat, and one retry of a `429` within the ten seconds. See the README for [timing and limits](../packages/askdare-slack/README.md#limits-and-timing).
- **Replies from the admin console:** for a bot answered in both places ([In the admin console](#in-the-admin-console)), a reply written in the console shows in the thread under "From the admin console", with the colleague's name only for a bot with `handoff.live.names`. Slack's event for that post is dropped, so the reply never reaches the visitor twice.

### In the admin console

With `admin.console.live`, your team answers live chats in the [admin console](admin.md), with nothing else installed ([ADR-0055](adr/0055-live-chat-from-the-console.md)). The chat happens in the conversation, as with Slack: the console is another way into it. Nothing changes for the visitor.

#### Ten minutes, locally

Start from the console's [Try it locally](admin.md#try-it-locally): `ADMIN_SECRET` in `.env.local` and the memory admin store. Give a bot live chat:

```ts
// askdare.config.ts
defineBot({
  id: 'support',
  // …
  handoff: { live: true },
});
```

Then turn live chat on in the console:

```ts
// app/api/chat/[...path]/route.ts
import { memoryAdminStore } from '@boldare/askdare';
import { createChatHandler } from '@boldare/askdare/next';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  admin: { store: memoryAdminStore(), console: { live: true } },
});
```

1. Restart `npm run dev`, open http://localhost:3000/api/chat/admin and sign in with the secret. **Live** is the first view.
2. Turn **Taking chats** on. With no notice and no channel, `offer` is `'open'`. A person is offered only while someone takes chats. Otherwise the visitor reads that nobody is available.
3. In another window, open http://localhost:3000 and ask the bot something. Once it has answered, press **Talk to a person**. The button shows only after the first answer.
4. The chat shows in the Live view. Open it and answer. Your reply shows in the visitor's window.
5. Press **End chat**. The bot answers again.

#### For production

- **A shared admin store,** Postgres or Upstash ([Choose an admin store](admin.md#1-choose-an-admin-store)). The memory store keeps the list and who takes chats per instance, so `doctor` fails it outside development.
- **A notice,** so that the team hears of a chat while nobody has the console open, and `url`, the page where they open it.
- **`allow`** with each colleague's role and bots, and their names in the sign-in token ([Sign in](admin.md#3-sign-in)).

```ts
// lib/chat.ts
import { createChatHandler, emailHandoff } from '@boldare/askdare/next';
import { postgresAdminStore } from '@boldare/askdare-postgres';
import nodemailer from 'nodemailer';
import { bots } from '../askdare.config';

const transport = nodemailer.createTransport(process.env.SMTP_URL);

export const chat = createChatHandler({
  bots,
  // With no liveChannel, the notice: it tells the team that a visitor waits.
  onHandoff: emailHandoff({
    to: 'support@example.com',
    from: 'chat@example.com',
    send: async ({ to, from, replyTo, subject, text }) => {
      await transport.sendMail({ to: [to].flat(), from, replyTo, subject, text });
    },
  }),
  admin: {
    store: postgresAdminStore(),
    console: {
      allow: {
        user_anna: 'owner',
        user_tom: { role: 'reviewer', bots: ['support'] },
      },
      live: { url: 'https://example.com/internal/askdare' },
    },
  },
});
```

#### The console's options

`admin.console.live` is `true`, `false` or an object. Its type is `ChatHandlerAdminConsoleLiveOptions`, from `@boldare/askdare/next`.

| Option | Default | Range | What it decides |
| --- | --- | --- | --- |
| `role` | `'reviewer'` | `'reviewer'`, `'developer'` or `'owner'` | The least role that may answer |
| `notify` | `onHandoff` for a bot the `liveChannel` doesn't answer, else nothing | a function such as `emailHandoff()`, or `false` | Who hears that a visitor waits |
| `url` | none | `https:` with a host, at most 2,048 characters, no whitespace, no user name or password | The link in the notice |
| `offer` | `'always'` for a bot the channel answers or that has a notice, else `'open'` | `'always'` or `'open'` | Whether a person is offered only while someone takes chats |
| `checkSeconds` | 5 | whole, 3 to 15 | How often the Live view polls while a chat is open |
| `sessionHours` | 8 | whole, 1 to 24, or `false` | How long someone who may answer stays signed in while the console is open |
| `onAction` | none | a function | Who joined, replied, ended, marked done or saved settings, never the text |
| `settings` | off | `true` or `{ role, fields }` | Each bot's live chat settings in the console ([Turn on the console](admin.md#2-turn-on-the-console)) |

`true` takes every default, and `false` turns it off. An unknown key or a value out of range stops the route with a `TypeError` that names the option.

**`notify`** gets the same report as `onHandoff`, contact details included, with the same 10 seconds. Without a channel that answers the bot, it runs before the chat opens. Where the channel answers too, it runs beside the channel's `open()`, so it also hears of a chat the channel fails to open. An explicit `notify` or `offer` applies to every bot. `notify` also gets a message left while nobody is available when nothing else takes it: no `onLead`, no `onHandoff`, and no channel that answers the bot.

**`url`** goes into the report as `live.url` ([What `onHandoff` receives](#what-onhandoff-receives)). It is your own setting, never taken from the request's `Host`. Each transport uses it in its own way:

- `emailHandoff()` prints it under "A visitor is waiting in a live chat now." ([Email](#email)).
- `webhookHandoff()` sends the whole report as JSON, `live` included.
- `hubspotHandoff()` and `zendeskHandoff()` ignore `live`. As the notice, they open a ticket for every chat, answered or not. Pass another function as `notify`, or `false`, to avoid that.

**`offer: 'open'`** offers a person only while someone who may answer the bot takes chats:

- **Taking chats** starts off in every tab. Turned on, the console marks it at once and then every minute, and the mark lapses after three minutes. So a closed laptop stops counting, and the view says on return how long it was away.
- Availability is asked again when a handoff form is sent, which can be long after it was shown. If nobody takes chats by then, the form is kept as a message.
- The bot's `handoff.available` must agree too, so office hours and `slackAvailability` keep working.
- With either value, a person is offered only while the admin store answers within two seconds and the bot has fewer than 200 open chats.
- `handoff.unavailable` still needs `handoff.available`: the console doesn't stand in for it ([While nobody is available](#while-nobody-is-available)).

**`checkSeconds`** sets the console's poll while a chat is open in the Live view. Otherwise the poll runs every 15 seconds. A browser may slow the timers of a hidden tab, so a console in the background can notice a chat later. What the polls cost is in [Costs](costs.md#handoff-and-forms).

**`sessionHours`** keeps someone who may answer signed in while the console is open, so that a half-written reply isn't lost. The page renews the 15-minute session token until `sessionHours` after sign-in. `false` keeps 15 minutes and no renewal. See [Sign in](admin.md#3-sign-in).

#### Slack, the console or both

With a `liveChannel` and `admin.console.live`, each bot's `handoff.live.answerIn` says where its new chats open ([ADR-0057](adr/0057-live-chat-settings-in-the-console.md)):

| `answerIn` | The app has a channel only | The app has the console only | The app has both |
| --- | --- | --- | --- |
| `'both'` (default) | A thread in the channel. The channel answers | A chat in the console. The console answers | A thread in the channel and an entry in the console. Either answers, also in turns |
| `'channel'` | A thread in the channel. The channel answers | Refused at startup | A thread in the channel. Only the channel answers |
| `'console'` | Refused at startup | A chat in the console. The console answers | A chat in the console. Nothing reaches the channel |

- **With both,** a reply from the console is stored first, then posted to the thread through the channel's `post` ([Your own live channel](#your-own-live-channel)), so the team in Slack sees it.
- **`'console'`** sends nothing to the channel: no request, no visitor's message, no reply. It takes the `notify` and `offer` defaults of an app without a channel.
- **`'channel'`** keeps the chat off the console's list, and the console's actions refuse it. Its conversation stays in the Conversations review.
- **An open chat stays where it began.** The value counts when a request is made.

With `settings`, the people who answer can change `answerIn` in the console, among places the code has set up ([Turn on the console](admin.md#2-turn-on-the-console)).

#### Who answers, and their names

Whoever may answer signs in to the console as for the rest of it ([Sign in](admin.md#3-sign-in)), with a role of at least `role` on the bot ([Roles](admin.md#roles)). A `reviewer` answers by default. Set `role: 'developer'` for a team whose reviewers only read.

A colleague's name comes from the `name` claim of the identity token your app signs. The visitor sees it only for a bot with `handoff.live.names`, and otherwise "Team" (`handoff.person`). Colleagues always see in the console who answers. Someone signed in with `ADMIN_SECRET` has no name.

#### Replying

- **The text** is Markdown, rendered through the chat's sanitizer as the bot's answers are.
- **At most 4,000 UTF-16 code units.** A longer text is refused, never cut.
- **60 replies a minute** per user.
- **The answers** are `stored`, `ended` (the chat is over), `deleted` (the visitor deleted the conversation) and `busy`. In every case but `stored`, the text stays in the field.
- **A resend** with the same ID after a lost connection stores once. A reply cut off by its 10 seconds after it was written may be stored twice.
- **A second person** is asked to confirm before their first reply to a chat someone else answers, and isn't blocked: a colleague who left must not hold a visitor.
- **On OpenAI's store,** which keeps no versions, a reply at the very moment a chat ends can land after the end.

#### When something fails

- **A notice that throws or times out** reaches `onError`. Where a channel answers the bot too, the chat opens whenever the channel opens it, whatever the notice did. Without one, the chat opens if someone takes chats. Otherwise the request ends as `saved` (with `onLead` and a form) or `failed`.
- **When the channel can't open a thread,** the chat opens for the console alone if someone takes chats. Otherwise it fails as before.
- **An admin store that fails,** or takes over two seconds to say who takes chats, counts as nobody, also with `offer: 'always'`. `onError` hears the error's class name.
- **At 200 open chats** a bot counts as nobody, and `onError` hears the bot's ID.

#### Refused at startup

Each message names the options:

- `admin.console.live` without `admin.store`, or with a store without `liveChats`.
- `settings` with a store without `liveSettings`.
- A channel named `console`.
- `answerIn: 'channel'` without a `liveChannel`, and `'console'` without `admin.console.live`.
- Where only the console answers a bot: `wholeConversation`, a handoff form with no notice, and a form for a message while nobody is available with nothing to receive it.
- `join` without `admin.console.live`, and `join` with `answerIn: 'channel'`.

**Warned at startup and in `doctor`:** no bot with `handoff.live`, every live bot on `'channel'`, and no user in `allow` with `role` or a higher one on a bot the console answers. **In `doctor` only:** a warning for a channel without `post()` when a bot is answered in both places, and a failure for the memory admin store outside development.

#### It turns the admin store on

`admin.console.live` needs `admin.store`, which then also records turns and ratings ([What the admin store keeps](admin.md#what-the-admin-store-keeps)). The list of live chats holds no text: see [Privacy](privacy.md#admin-store) for what it keeps, and [Costs](costs.md#handoff-and-forms) for what the polls cost on each store.

#### Joining a chat nobody asked for

Watching a conversation and stepping in ([ADR-0055](adr/0055-live-chat-from-the-console.md), decision 8):

```ts
// askdare.config.ts
defineBot({
  id: 'support',
  // …
  handoff: { live: { join: true } }, // or { checkSeconds: 30, notice: true }
});
```

- **`handoff.live.join`** is `true` or `{ checkSeconds, notice }`, off by default. It needs `admin.console.live` and `handoff.live`.
- **In the Conversations review,** **Join chat** shows for a user who may answer, while the conversation was active in the last 10 minutes and no chat waits or goes on. The first message joins. The Live view then opens on the chat.
- **While an answer streams,** the join answers `busy`. The page sends it again every 3 seconds for up to 3 minutes.
- **It isn't a handoff:** no count, no `onHandoff` or `notify`, and neither `available` nor who takes chats is asked.
- **The visitor's page** looks for a colleague every `join.checkSeconds` ([While a person is asked or writing](#while-a-person-is-asked-or-writing)). With `notice` on, the AI notice says "People from our team can read this chat and join it." (`handoff.joinNotice`).
- **On OpenAI's store** without `admin.transcripts`, Join chat shows only in a conversation's first 10 minutes, since that store keeps no message times.
- **The AI SDK and AG-UI add-ons** carry no live chat, so such a bot leaves `join` off.

### Your own live channel

A live channel implements `LiveChannel` from `@boldare/askdare/next`:

```ts
import type { LiveChannel } from '@boldare/askdare/next';

const channel: LiveChannel = {
  name: 'helpdesk', // the route: POST /api/chat/handoff/helpdesk
  async open(report, live) {
    // Post the request. With `live`, store `live.ref` where the vendor hands it back with every
    // event of the chat; return your target for later calls, such as `channel:thread`.
    return 'C0123:1700000000.000100';
  },
  async send(target, { text, at }, signal) {
    // Post the visitor's message. Escape your vendor's markup and mentions.
  },
  async close(target, reason, signal) {
    // Tell the person it ended: 'person', 'idle', 'missed' or 'gone'.
  },
  // Optional: needed only for a bot with handoff.live.wholeConversation.
  async earlier(target, { report, messages, omitted, active }, signal) {
    // Post the messages your request didn't show, asking active() before each post.
  },
  // Optional: shows the admin console's replies in the thread, for a bot answered in both places.
  async post(target, { text, name, at }, signal) {
    // Escape as in send, and never present the post as the visitor's.
  },
  async receive(request) {
    // Verify the vendor's signature and timestamp; throw when they don't match.
    return { response: new Response(null, { status: 200 }), events: [] };
  },
};
```

- **Escape the visitor's text.** `send` gets it raw (trimmed, and after the bot's `onInput`), and so do the report's texts in `open`: askdare doesn't know your vendor's markup. Escape it before posting, or the visitor can mention, link or format as your vendor reads it (Slack: `&`, `<` and `>` as `&amp;`, `&lt;` and `&gt;`, which defuses `<!channel>`, `<@U123>` and `<https://example.com|label>`).
- **Mark the visitor's words as theirs.** `send` and `close` usually post as the same bot, so a visitor can type your closing sentence. Show their text in something they can't type, such as a quote or another author, in the notification too. In a plain-text report, start every line of their text with a mark.
- **`open`, `send` and `close`** have 10 seconds each, and `earlier` 150 seconds. A throw or the deadline is a failure, reported to `onError` by the error's class name. A failed `open` fails the handoff. A failed `send` answers the visitor's message with an error and stores nothing, so they can send it again. A failed `earlier` changes nothing in the chat.
- **`earlier`** posts the conversation before the request, for a bot with `handoff.live.wholeConversation`, which needs it. askdare calls it once, in the background, after the chat is open. It gets the report `open()` got, the messages oldest first, ending with the report's transcript so you can tell which ones your request showed, and how many older ones the limits left out (`omitted`, with `exact: false` when the reading stopped early). The rules:
  - Post only the messages your request didn't show.
  - Escape and mark every text as `send` must, and never start a post with text the visitor could have typed.
  - Call `active()` before each post, and stop quietly when it is false: the chat is over, or the conversation is gone. It throws when the store can't be read.
  - When a post fails, `active()` throws or `signal` aborts, say once in the thread that earlier messages are missing, if the vendor still takes a post, then throw.
- **`post`** shows a reply written in the [admin console](#in-the-admin-console) in the thread. askdare calls it after the reply is stored, with 10 seconds. `name` is the colleague's, only for a bot with `handoff.live.names`. Escape `text` and `name` as `send` requires, and never present the post as the visitor's. A throw reaches `onError` by its class name, and the reply stays stored. Without `post`, the thread doesn't show the console's replies, and `doctor` warns when a bot is answered in both places.
- **With `admin.console.live`,** the channel name `console` and targets that start with `console:` are reserved for the console's own chats. The route refuses to load with a channel named `console`, and an `open()` that returns a `console:` target counts as failed.
- **`receive`** gets every request to `POST <basePath>/handoff/<name>`, which has none of the chat's checks: it is the only thing that authenticates the vendor. The body is at most 64 KB, and requests are limited per IP. Return the vendor's response at once; askdare applies the events after it (`after()` on Next.js), at most 20 a request.
- **An event** is `{ kind: 'message', ref, id, target, text, name?, avatar? }` or `{ kind: 'end', ref, id, target }`. `ref` is the sealed reference `open()` got, `target` the one `open()` returned, and `id` the vendor's event ID: each is applied once in 10 minutes, so retries are safe. `text` is plain Markdown, cut at 4,000 UTF-16 code units (JavaScript's `length`).
- **An event for a chat that is over,** or whose conversation was deleted, gets `close(target, 'gone')` once, so the person learns the visitor has gone.
- **The target** must match `[A-Za-z0-9._:-]{1,128}`: it is stored in the conversation's notes.
- **Pictures:** list where they come from in `avatarOrigins`, such as `['https://*.example-cdn.com']` (`https://` and a host, or `*.` and a domain; anything else stops the route from loading). An `avatar` must be an `https:` URL of up to 512 characters on one of them, or it is dropped and the message keeps the person's initials.

`memoryLiveChannel()` from `@boldare/askdare/testing` records askdare's calls and builds signed inbound requests, for your tests.

## Texts and styling

- **Texts:** `handoff.button`, `handoff.connecting`, `handoff.sent`, `handoff.sentTo`, `handoff.saved`, `handoff.unavailable`, `handoff.unavailableTitle`, `handoff.failed` and `handoff.limited`, and for live chat `handoff.waiting`, `handoff.asked`, `handoff.joined`, `handoff.joinedName`, `handoff.live`, `handoff.ended`, `handoff.endedName`, `handoff.missed` and `handoff.person`, and for joining `handoff.joinNotice`, in every built-in language. Override them with `widget.texts` ([Texts](texts.md)).
- **Parts:** `handoff` (the button), `handoff-status` (with `data-state`) and `handoff-link` (your `unavailable.link`), plus the [form's parts](forms.md#texts-and-styling). A person's message has `data-author="person"` on its `message` part, `author` for the label over it, and an `avatar` with `data-author="person"`. The lines are `notice` (with `data-state`), with their time in `notice-time`; the notice under the field has `data-state="live"` while a person writes ([Styling](styling.md)). By default the live chat's messages show times too, in `message-time`, with `day` separators (`widget.times`, [Message times](styling.md#message-times)). They take the theme's muted text and border colours.
- **In your own markup:** `HandoffButton`, `HandoffStatus`, `MessageNotices` and `MessageAuthor` from `@boldare/askdare/react`, and `actions.handoff()` ([React](react.md#handoff-and-forms)). `useMessage()` has `author`, `name`, `avatar` and `notices` on a message, and `handoffMessage` and `handoffLink` with your words while nobody is available. `useChat().state.handoffOffered` says whether the server last said a person is offered.

## Check it

- Run the app and `npx @boldare/askdare doctor`: each bot with handoff lists "Handoff is on, and onHandoff receives the requests.", or, with live chat, where its chats are answered: "Live chat is on, through the live channel …", "Live chat is on, answered from the admin console.", "Live chat is on, answered through the live channel … and the admin console.", or, with `answerIn`, a line that names the one place and the option.
- With `admin.console.live`, open the console, turn **Taking chats** on, press **Talk to a person** in the chat and answer from the **Live** view. The reply shows in the chat, and **End chat** brings the bot back.
- Press the headset button (**Talk to a person**) and send the form. Your receiver or inbox gets the request, and the chat says "Done…".
- To see the other states, make `available` return `false` (a message to leave), or point `url` at a receiver that answers `500` (`saved` with `onLead`, otherwise `failed`).
- `onError` receives every failed delivery, by the error's class name.
