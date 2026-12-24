---
'@boldare/askdare-upstash': minor
---

The admin store sums what the model provider says it charged by day, and counts the turns that sum may miss a part of. A count or charge that Redis can't add is left out before anything is written, instead of failing after the turn was stored. Days recorded before have none and stay priced from your own prices.
