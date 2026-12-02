---
"@boldare/askdare-admin": minor
---

The dashboard compares prompt versions (ADR-0039). Once you pick a bot, a **Version** filter narrows every view to one of its versions, and a new **Versions** view shows one row per version for the chosen days: new conversations, turns and failed turns, cost and cost per conversation, 👍 and 👎 with the 👎 share of rated answers, the unanswered share, the handoff rate, leads per 100 conversations and the first day the version answered. Every rate sits next to its n; there are no p-values or winner badges, and the docs' "Reading a comparison" shows how to check a difference. A `viewer` sees it, as the other daily totals. Use it with `@boldare/askdare` 0.8 or later.
