# @boldare/askdare-hubspot

A handoff transport for [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare): each request for a person becomes a ticket in HubSpot, associated with the visitor's contact.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-hubspot)

When a visitor asks for a person, or the bot hands over, askdare calls your `onHandoff` ([Handoff to a person](https://github.com/boldare/askdare/blob/main/docs/handoff.md)). `hubspotHandoff()` is that function: it finds or creates the visitor's contact by email and creates a ticket for your team. The team answers the visitor by email from HubSpot. It is one-way: nothing from HubSpot reaches the chat, and there is no live chat ([ADR-0044](https://github.com/boldare/askdare/blob/main/docs/adr/0044-live-chat.md), decision 9).

The add-on calls HubSpot's [dated API](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/tickets/create-ticket) version `2026-09` with `fetch`. It has no dependencies and no HubSpot SDK.

## Install

```bash
npm install @boldare/askdare-hubspot
```

## Use

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { hubspotHandoff } from '@boldare/askdare-hubspot';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onHandoff: hubspotHandoff({ token: process.env.HUBSPOT_SERVICE_KEY ?? '' }),
});
```

The bot needs `handoff` turned on. Give it a handoff form with an `email` field, or sign visitors in with an email, so the ticket has a contact to answer ([Contact details](https://github.com/boldare/askdare/blob/main/docs/handoff.md#contact-details)).

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `token` | required | A HubSpot service key, or an existing private app token, with the [scopes below](#set-up-hubspot). It is trimmed, and must have no spaces or control characters. |
| `pipeline` | `0` | The internal ID of the ticket pipeline. `0` is HubSpot's original pipeline. Needs `stage`, since each pipeline's statuses have their own IDs. |
| `stage` | `1` | The internal ID of the status a ticket starts in. `1` is "New" in HubSpot's original pipeline. |
| `owner` | none | The ID of the HubSpot owner each ticket is assigned to: a string of 1 to 20 digits. |
| `legalBasis` | none | The legal basis a new contact gets on an account whose data privacy settings are on ([below](#accounts-with-data-privacy-settings-on)). One of HubSpot's values: `'Legitimate interest – prospect/lead'`, `'Legitimate interest – existing customer'`, `'Legitimate interest - other'`, `'Performance of a contract'`, `'Freely given consent from contact'`, `'Not applicable'`. |

A value that doesn't fit throws a `TypeError` when `hubspotHandoff()` is called, at startup. No message quotes the value.

## What reaches HubSpot

- **A contact**, found or created by the visitor's email (`POST /crm/objects/2026-09/contacts/batch/upsert`). Only `email` is written, and `legalBasis` to a new contact when HubSpot asks for one ([below](#accounts-with-data-privacy-settings-on)). An upsert overwrites what it writes, so a visitor who types someone else's address can't change that person's name or phone. The email comes from the handoff form's `email` field, or from the signed-in identity. Without a valid email there is no contact.
- **A company, from HubSpot itself.** By default, HubSpot creates a company from the email's domain when it creates a contact, and associates the two. That is a setting of your HubSpot account, not something the add-on sends.
- **A ticket** (`POST /crm/objects/2026-09/tickets`), associated with the contact when there is one:
  - `subject`: fixed text with the bot and the reason, such as "Handoff request from support: a complaint".
  - `content`: plain text with the reason, who asked, the language and time, the handoff, conversation and visitor IDs (the visitor's is a pseudonym), the signed-in user, the contact details (marked as typed by the visitor and not verified, unless they are only the signed-in user's address), and the last line "Answer the visitor by email from this ticket, at …".
  - `hs_pipeline` and `hs_pipeline_stage` (HubSpot requires both since API version 2026-09), and `hubspot_owner_id` when set.
  - `askdare_handoff_id`: the request's `id`.
- **The bot's `content` level decides the rest.** With `'none'` (the default), nothing from the conversation. With `'summary'`, also the model's summary. With `'transcript'`, also the visible messages, each under `Visitor:` or `Bot:`. Every line of the summary, of a message and of a field with more than one line starts with `>`, so nothing a visitor types can pass for another part of the ticket. The add-on adds nothing the report doesn't carry. The description holds at most 60,000 characters: the oldest messages are dropped first, with a note that they were cut.
- **Plain text, with clickable addresses.** HTML and Markdown in the description show as typed. HubSpot's ticket view still turns a bare web address into a link, so a link a visitor wrote is one click away for your team. Treat it like a link in an email from a stranger.

Visitors' text, contact details and allowed content then stay in your HubSpot account under its retention. Name HubSpot in your privacy notice ([Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#handoffs-and-leads)).

## Set up HubSpot

1. **A service key.** In HubSpot, create an [account service key](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys) with these scopes:
   - `tickets` (or `crm.objects.tickets.write`)
   - `crm.objects.contacts.read`
   - `crm.objects.contacts.write`

   HubSpot recommends service keys now that [legacy private apps can't be created](https://developers.hubspot.com/changelog/legacy-private-app-creation-sunset). An existing private app token with the same scopes works the same way. Keep the key in the app's environment (`HUBSPOT_SERVICE_KEY`), never in code. On Vercel, mark it Sensitive.
2. **The property `askdare_handoff_id`.** In HubSpot's property settings, create a ticket property:
   - field type: single-line text
   - internal name: exactly `askdare_handoff_id`
   - require unique values: on

   Or create it with the Properties API, with `"hasUniqueValue": true`. A property can be made unique only when it is created, never later, and a new unique property can't reuse the internal name of a deleted one. So turn unique values on the first time.
3. **The legal basis**, if your account's data privacy settings are on ([below](#accounts-with-data-privacy-settings-on)).
4. **The pipeline, the status and the owner**, if the defaults don't fit:
   - Pipelines and statuses take internal IDs, not their labels. HubSpot's ticket pipeline settings and its Pipelines API show them. Pass them as `pipeline` and `stage`. Without them, tickets go to HubSpot's original pipeline, whose ID is `0` with statuses `1` (New) to `4` (Closed). Set `stage` alone for another status of that pipeline, and both for another pipeline.
   - An owner's ID is not their user ID. HubSpot's Owners API lists it as `id`.

### Accounts with data privacy settings on

HubSpot's data privacy settings (Settings, Privacy & Consent) are on by default for accounts in the EU. Then HubSpot refuses to create a contact without a legal basis (`hs_legal_basis`), and updates an existing one without it.

- **Without `legalBasis`**, a visitor HubSpot doesn't know yet gets a ticket with no contact. Their email stays in the ticket's text, so your team can still answer. A known visitor's ticket is associated as usual.
- **With `legalBasis`**, the add-on creates the contact with it, and associates the ticket. Choosing the legal basis is your decision, under your privacy notice, so the add-on has no default.
- **An existing contact is never changed.** The first upsert writes only the email. The legal basis goes into a second one, sent only after HubSpot refused to create the contact without it.

## Check it

- **With `doctor`.** `npx @boldare/askdare doctor` asks HubSpot whether it takes the key, and whether `askdare_handoff_id` exists and requires unique values. It also asks whether the pipeline has the status your tickets start in, and, with `owner` set, whether that owner exists; that last check needs the scope `crm.objects.owners.read`, and `doctor` says so when the key doesn't have it. It only reads and creates nothing. It doesn't check the contact scopes, and a function of your own around `hubspotHandoff()` hides the check.
- **By hand.** Open the chat, press **Talk to a person**, fill in the form with your own email, and find the ticket in HubSpot. It is associated with your contact, unless HubSpot asked for a legal basis that you didn't set ([above](#accounts-with-data-privacy-settings-on)).
- **When it fails,** the visitor sees "failed" (or "saved", with `onLead`), and `onError` gets `internal_error` with the class name `HubSpotHandoffError`, never its message. If you log the error yourself, its message names the step (`contact` or `ticket`) and what went wrong: a timeout, a broken connection, a redirect, or HubSpot's status. With a status come HubSpot's category and correlation ID when its answer has them. The correlation ID identifies the request at HubSpot. The message never holds the token, the report or HubSpot's own message.

## Failures, retries, duplicates and rate limits

- **A call has 9 seconds** from its start, within the ten seconds askdare gives a handoff, and each request at most 4. Redirects are not followed.
- **Only a `429` is retried,** once, after a second, if the time allows. A `401`, `403`, `5xx`, a network error, an answer cut off or a timeout throws at once, and the handoff ends failed. So does an email HubSpot refuses for the contact.
- **Duplicates count as delivered.** HubSpot has no idempotency header, so the unique property stands in for one. When HubSpot refuses a ticket because `askdare_handoff_id` already has that value, the same handoff was already delivered, and the call resolves. A handoff makes one ticket.
- **A missing property throws** "The ticket property askdare_handoff_id does not exist in HubSpot", and is never taken as a duplicate.
- **Rate limits:** each handoff makes one request without an email, two with one, and three when HubSpot asks for a legal basis and `legalBasis` is set, plus one per `429`. Free and Starter accounts allow 100 requests per 10 seconds, shared with every other app on the account.

## Tests

The unit tests run against a fake HubSpot in memory (msw):

```bash
pnpm test packages/askdare-hubspot
```

A smoke test runs against a real HubSpot developer test account, only with `SMOKE_HUBSPOT_TOKEN` set. Each run creates one contact and one ticket and deletes both. On an account with data privacy settings on, it also needs `SMOKE_HUBSPOT_LEGAL_BASIS` ([Live testing](https://github.com/boldare/askdare/blob/main/docs/live-testing.md#the-hubspot-handoff-against-a-test-account)):

```bash
pnpm smoke packages/askdare-hubspot
```

## Requirements

`@boldare/askdare` in the range of its peer dependency, and Node.js 22 or later.

## License

MIT © Boldare
