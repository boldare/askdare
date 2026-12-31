---
'@boldare/askdare': minor
'@boldare/askdare-slack': minor
---

After a live chat that nobody joined, a bot can offer its form for a message, its words and its link. `handoff.unavailable.afterMissed` in `defineBot` turns it on. It needs `handoff.live` and something to offer, and it is off by default. Without it, nothing changes.

Once a request has waited `waitMinutes` and nobody joined, the server stores the offer with the chat's `missed` note. askdare's chat shows it right after the line that says nobody could join, and so does a reload. A visitor who already left an email with the request gets the words and the link without the form. The `message` and `link` functions get the request's language and no identity.

The message goes where a message left while nobody is available goes. With `onLead`, its source has `why: 'missed'` and `missedId`, the `id` of the request nobody joined. Without `onLead`, `onHandoff` gets it with `available: false`, an `id` of its own and `missedId`. It doesn't count as another handoff. The email and Slack texts of such a report name the missed chat's handoff ID.

New: `afterMissed` on `HandoffUnavailable`, `missedId` and `why: 'missed'` on `ChatLeadReport`, `missedId` on `ChatHandoffReport`, and `afterMissed` in `ChatConfig.handoffUnavailable`, which a bot with the option now gets also without the button. Code that switches over every value of `why` needs a case for `'missed'`.
