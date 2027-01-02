# @boldare/askdare-hubspot

## 0.2.0

### Minor Changes

- 8aa29ad: Needs `@boldare/askdare` 0.10: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.9 doesn't get it from its `^` range.

### Patch Changes

- Updated dependencies [6fd5c0e]
- Updated dependencies [4772544]
- Updated dependencies [7b7207f]
- Updated dependencies [020cdc3]
- Updated dependencies [8fc1138]
- Updated dependencies [480e07e]
- Updated dependencies [3d5ec90]
- Updated dependencies [5d81d63]
- Updated dependencies [9a8c2a5]
- Updated dependencies [269ee4f]
- Updated dependencies [6abca99]
- Updated dependencies [6d69c26]
- Updated dependencies [69203ec]
- Updated dependencies [9ca1f1d]
- Updated dependencies [6c60ba8]
- Updated dependencies [9fb7455]
- Updated dependencies [a94c799]
- Updated dependencies [d8f32c1]
- Updated dependencies [33ba7e3]
- Updated dependencies [4d63448]
- Updated dependencies [d195059]
- Updated dependencies [2e9c49c]
- Updated dependencies [bf83ccf]
- Updated dependencies [e87a8fa]
- Updated dependencies [b924284]
- Updated dependencies [14e8bce]
- Updated dependencies [b8649a3]
- Updated dependencies [115c91d]
- Updated dependencies [4327897]
- Updated dependencies [54ffc92]
- Updated dependencies [b600f45]
- Updated dependencies [71eb8de]
- Updated dependencies [984fb01]
  - @boldare/askdare@0.10.0

## 0.1.1

### Patch Changes

- a6e8276: `askdare doctor` now also checks where HubSpot tickets go: that the pipeline has the status they start in, and, when `owner` is set and the key may read owners, that the owner exists. Before, a wrong `pipeline`, `stage` or `owner` showed only when a visitor's request failed.
- Updated dependencies [a6e8276]
- Updated dependencies [795c053]
- Updated dependencies [a6e8276]
- Updated dependencies [a6e8276]
- Updated dependencies [a6e8276]
- Updated dependencies [0c04d73]
  - @boldare/askdare@0.9.1

## 0.1.0

### Minor Changes

- 99f36c1: New package `@boldare/askdare-hubspot`: each handoff to a person becomes a HubSpot ticket (ADR-0044, decision 9). `hubspotHandoff({ token, pipeline?, stage?, owner?, legalBasis? })` is an `onHandoff` transport for `createChatHandler`, written with `fetch` and no HubSpot SDK.
  
  - The visitor's contact is found or created by email, and the ticket is associated with it. An existing contact gets nothing but the address. Your team answers from HubSpot by email.
  - The ticket's subject names the bot and the reason. Its description holds the reason, the bot, the language, the IDs and the contact details as plain text, plus the summary or the messages only as the bot's `content` allows. Every line the visitor or the model wrote there starts with `>`, so it can't pass for another part of the ticket.
  - `pipeline` and `stage` are internal IDs. Without them the ticket goes to HubSpot's original pipeline (`0`) and its first status (`1`). `owner` sets the ticket's owner.
  - `legalBasis` is the legal basis for a new contact on an account with data privacy settings on. Without it, such a visitor's ticket has no contact.
  - Each report's `id` goes in the ticket property `askdare_handoff_id`, which you create with unique values. HubSpot refuses a retry of the same handoff as a duplicate, which counts as delivered, so a handoff makes one ticket.
  - A `429` gets one retry. Any other failure throws within the handoff's ten seconds, so the visitor sees `failed`, or `saved` through `onLead`.
  - `token` is a HubSpot service key, or an existing private app token, with the `tickets`, `crm.objects.contacts.read` and `crm.objects.contacts.write` scopes. It never appears in an error.
  - `npx @boldare/askdare doctor` checks the key and the property, and creates nothing.
  
  It calls HubSpot's dated API version 2026-09.

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0
