# @boldare/askdare-zendesk

A handoff transport for [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare): each request for a person becomes a ticket in your Zendesk, with the visitor as requester.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-zendesk)

When a visitor asks for a person, or the bot hands over, askdare passes a report to your `onHandoff` function ([Handoff to a person](https://askdare.vercel.app/docs/handoff)). `zendeskHandoff()` is that function for a team on Zendesk. It creates a ticket with the reason, the bot, the language and the content the bot allows, and your team answers from Zendesk by email ([ADR-0044](https://github.com/boldare/askdare/blob/main/docs/adr/0044-live-chat.md), decision 9).

It is one-way: the visitor gets the team's answer by email, not in the chat. Live chat through Sunshine Conversations is planned for later.

The add-on calls Zendesk's API over `fetch`. It has no dependencies and no Zendesk SDK.

## Install

```bash
npm install @boldare/askdare-zendesk
```

## Use

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { zendeskHandoff } from '@boldare/askdare-zendesk';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: zendeskHandoff({
    subdomain: process.env.ZENDESK_SUBDOMAIN ?? '',
    clientId: process.env.ZENDESK_CLIENT_ID ?? '',
    clientSecret: process.env.ZENDESK_CLIENT_SECRET ?? '',
    groupId: process.env.ZENDESK_GROUP_ID ? Number(process.env.ZENDESK_GROUP_ID) : undefined,
  }),
});
```

The bot needs `handoff` in `defineBot`, ideally with a form that asks for `email` and `name` ([Handoff to a person](https://askdare.vercel.app/docs/handoff#turn-it-on)). The options are checked when the route loads. A wrong one throws a `TypeError` that names it, and no request is made until the first handoff.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `subdomain` | required | Your Zendesk subdomain only: `acme` for acme.zendesk.com. Every request goes to `https://<subdomain>.zendesk.com`. |
| `clientId` | required | The ID of a confidential OAuth client ([below](#create-the-oauth-client)). |
| `clientSecret` | required | Its secret, from your app's environment. |
| `groupId` | none | The group the tickets go to. Without it, your Zendesk's own rules assign them. |
| `tags` | `['askdare']` | The tickets' tags. The handoff's reason, such as `complaint`, is always added. No spaces or commas. |

## Create the OAuth client

Zendesk's API tokens are going away: accounts created since 2026-07-28 can't use them, new ones are blocked since 2026-10-27, and all of them stop working on 2027-04-30. So the add-on signs in with an OAuth client and the client credentials grant.

1. **A dedicated agent owns the client.** Create an agent only for this, such as "Website chat". Zendesk attributes the tickets to the user who created the client, and that user's role bounds what the token can do. If the agent loses that role or is removed, the token stops working and every handoff fails. Creating a client takes an admin, or an agent whose role can manage the API, so give the agent the narrowest such role your plan offers.
2. **Signed in as that agent,** go to Admin Center, then Apps and integrations, then APIs, then OAuth clients, and add a client:
   - **Client kind:** Confidential. Only confidential clients can use client credentials.
   - **Scopes:** allow `tickets:write` only. The add-on asks for exactly that scope, and Zendesk refuses a token request for a scope the client doesn't allow (`400 invalid_scope`).
3. **Copy the secret** into your app's environment (`ZENDESK_CLIENT_SECRET`), never into code or a client bundle. Zendesk shows it once.

In a live test on a trial account (2026-12-15), `tickets:write` alone was enough for Zendesk to create a requester it didn't know yet. Zendesk creates requesters depending on the account's settings, so if the tickets of new visitors fail with a `403` on yours, allow `users:write` on the client as well, and tell us in an issue.

The add-on asks for a token that lasts 30 minutes, so a client created before 2026-04-30 doesn't get one that never expires. There is no refresh token: it exchanges the credentials again when the token is about to expire.

Then run the app and `npx @boldare/askdare doctor`: it asks Zendesk for a token, which proves the subdomain, the client, its secret and its scope, and creates no ticket. It doesn't check `groupId`, and a function of your own around `zendeskHandoff()` hides the check.

## What the ticket holds

| Field | Value |
| --- | --- |
| `subject` | Fixed text with the bot and the reason, such as "Handoff request from support: a complaint". Nothing the visitor typed. |
| `comment` | A private note (`public: false`) with the reason, who asked, the bot, the language and time, the handoff, conversation and visitor IDs, the signed-in user, the contact details, and the summary and messages when the bot's `content` option adds them. |
| `requester` | The visitor's `name` and `email`, from the handoff form or the signed-in user. |
| `external_id` | The handoff's `id`, to find the ticket again. |
| `tags` | `askdare` (or your `tags`) and the reason. |
| `group_id` | `groupId`, when set. |

- **The note is private.** Zendesk's default trigger emails a public first comment to the requester. The visitor typed that address, which may not be theirs, and the note holds internal IDs and maybe the conversation. So the visitor gets nothing until your team replies publicly. That first public reply is what reaches them by email.
- **Plain text, escaped only where Zendesk renders Markdown.** The note goes as the comment's `body`, with no HTML. Live tests on a trial account showed two cases:
  - **With a requester** (2026-12-15), Zendesk shows the note as plain text. The add-on escapes nothing in it, so a Markdown link in it stays text, with its address. Escapes would only show as backslashes.
  - **Without a requester** (2026-12-16), the ticket belongs to the OAuth client's agent and Zendesk renders the note as Markdown: a link became clickable under its text, and `**text**` became bold. So the add-on escapes the Markdown in everything the visitor, the model or the signed-in user supplied. Links, images, HTML and emphasis in that text then show as typed, with no visible backslashes. Some formatting, such as a list, can still render. The bot ID, the language, the form's field names and the IDs match fixed patterns and stay as they are.

  A form with a required `email` doesn't rule out the second case: the form accepts some addresses the add-on refuses as a requester, such as `a,b@example.com` ([below](#without-a-contact)).
- **What the add-on didn't write is marked.** Every line of the summary, of a message and of a field with more than one line starts with `>`, so nothing a visitor types can pass for another part of the note. The contact details are marked as typed by the visitor and not verified, unless they are only the signed-in user's address.
- **The size.** Zendesk cuts comments over 64 kB without an error. The add-on keeps the note under 60,000 bytes. It leaves out the oldest messages first and says how many, and cuts the text itself only when that isn't enough.

### Without a contact

When the report has no valid email, from the form or a signed-in user, the ticket has no `requester`. Zendesk then makes the OAuth client's agent the requester. The note's last line says the visitor left no email address, or that the address they gave isn't one Zendesk can take as a requester, such as `a,b@example.com`, which the form accepts. Nobody can answer the visitor from that ticket. Give the bot a handoff form with `email` and `name` fields ([Forms](https://askdare.vercel.app/docs/forms)) and make `email` required.

A visitor's email that Zendesk doesn't know yet creates a new end user, depending on your account's settings. A known one is reused, and its name isn't changed.

## Delivery

- **Ten seconds.** askdare waits ten seconds for `onHandoff`. The add-on finishes within nine: each request has four seconds at most, and redirects aren't followed.
- **One retry.** A network error, a timeout, a `429` or a `5xx` gets one retry, of whichever request failed. It waits 500 ms, or the `Retry-After` of a `429`, and is skipped when it wouldn't fit in the nine seconds. Any other answer, such as a `403` or a `422`, throws at once. A throw means the handoff failed: the visitor is told, or their message is saved through `onLead`.
- **Idempotency.** Every ticket request sends the handoff's `id` as `Idempotency-Key`, and a retry sends the same body. Zendesk then answers a repeat within two hours with the first ticket, so a retry makes no duplicate.
- **Rate limits.** Zendesk allows 200 requests a minute on Team plans, more on higher ones. A handoff takes one request, plus a token exchange every half hour or so.
- **The token** is kept in memory, per `zendeskHandoff()` call, until a minute before it expires. Handoffs at the same time share one exchange. A serverless function's cold start has no token yet and exchanges again. A `401` on a kept token drops it, exchanges again and retries the ticket once.

## Errors and privacy

- **What reaches Zendesk:** the requester's name and email, and the note's text: the report's fields and only the content the bot's `content` option allows. It stays under your Zendesk account's retention. Name Zendesk in your privacy notice.
- **The add-on logs nothing.** Its errors say what happened and what to check, such as "Zendesk refused the OAuth client (401 invalid_client). Check clientId and clientSecret." They hold the status and at most Zendesk's error code, never the client secret, the token, the visitor's text or anything else of Zendesk's answer. askdare passes only the error's class name, `ZendeskHandoffError`, to `onError`.
- **A `422`** names `groupId` only when you set it. Otherwise it says to check the ticket's fields and the account's state: a trial account that Zendesk locked after sign-up answered every ticket with `422 RecordInvalid`.
- **Answers aren't read.** A ticket's answer holds the ticket and the visitor's details, so it is dropped unread. Only the token request's successful answer, for the token, and the `error` code of a `4xx` answer are read.

## Plans

Ticket creation through the API works on every Zendesk plan, Team included, and Zendesk's article on managing OAuth access lists Support Team among its plans. One third-party guide says Team plans can't manage OAuth clients. If you can't add a client in Admin Center, check with Zendesk.

This add-on runs inside your own app with your own OAuth client, which is what Zendesk's developer policy allows for an integration a customer builds for its own use.

## Tests

The unit tests run against a fake Zendesk API built with MSW. Before a release, the maintainer runs a smoke test against a Zendesk trial ([live testing](https://github.com/boldare/askdare/blob/main/docs/live-testing.md#the-zendesk-handoff-against-a-trial-account)).

## Requirements

`@boldare/askdare` in the range of its peer dependency (each askdare release brings a matching add-on release), and Node.js 22 or later, on the Node.js runtime.

## License

MIT
