---
"@boldare/askdare-admin": minor
---

The dashboard follows the console's roles (ADR-0034): it declares the least role of each handler, so a `viewer` gets the daily totals and a `reviewer` and above also the conversations, the 👎 answers and transcripts. A user limited to some bots sees only theirs, with totals summed over them and lists of one bot at a time. Use it with `@boldare/askdare` 0.8 or later, where core enforces the roles and gives the handlers a store view limited to the user's bots.
