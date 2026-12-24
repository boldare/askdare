---
"@boldare/askdare-hubspot": minor
---

New package `@boldare/askdare-hubspot`: each handoff to a person becomes a HubSpot ticket (ADR-0044, decision 9). `hubspotHandoff({ token, pipeline?, stage?, owner?, legalBasis? })` is an `onHandoff` transport for `createChatHandler`, written with `fetch` and no HubSpot SDK.

- The visitor's contact is found or created by email, and the ticket is associated with it. An existing contact gets nothing but the address. Your team answers from HubSpot by email.
- The ticket's subject names the bot and the reason. Its description holds the reason, the bot, the language, the IDs and the contact details as plain text, plus the summary or the messages only as the bot's `content` allows. Every line the visitor or the model wrote there starts with `>`, so it can't pass for another part of the ticket.
- `pipeline` and `stage` are internal IDs. Without them the ticket goes to HubSpot's original pipeline (`0`) and its first status (`1`). `owner` sets the ticket's owner.
- `legalBasis` is the legal basis for a new contact on an account with data privacy settings on. Without it, such a visitor's ticket has no contact.
- Each report's `id` goes in the ticket property `askdare_handoff_id`, which you create with unique values. HubSpot refuses a retry of the same handoff as a duplicate, which counts as delivered, so a handoff makes one ticket.
- A `429` gets one retry. Any other failure throws within the handoff's ten seconds, so the visitor sees `failed`, or `saved` through `onLead`.
- `token` is a HubSpot service key, or an existing private app token, with the `tickets`, `crm.objects.contacts.read` and `crm.objects.contacts.write` scopes. It never appears in an error.
- `npx @boldare/askdare doctor` checks the key and the property, and creates nothing.

It calls HubSpot's dated API version 2026-09.
