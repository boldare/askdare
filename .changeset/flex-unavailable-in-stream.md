---
'@boldare/askdare': patch
---

`askdare eval` with `eval: { serviceTier: 'flex' }` now waits when OpenAI's Flex tier has no capacity, as documented, instead of stopping the whole run as if OpenAI were down. OpenAI reports it inside the answer's stream, with the code `flex_unavailable` and no HTTP status, which askdare didn't recognize; the case is now retried after 15, 30, 60 and 120 seconds and reported as not run if Flex stays unavailable.
