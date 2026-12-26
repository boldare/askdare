---
'@boldare/askdare': patch
---

A request for a person that ends as `unavailable` no longer counts against `handoff.limits`. Before, a visitor who asked while nobody was available was told "You've already asked for a person" on the next try in the same conversation, even once someone was there, though nobody had been told. Requests that reach your team, fail on delivery or show the form count as before.
