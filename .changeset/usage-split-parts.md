---
'@boldare/askdare': patch
'@boldare/askdare-postgres': patch
'@boldare/askdare-upstash': patch
---

The admin stores ignore a `usageByModel` with a part that has no counts, instead of throwing, and a part without tokens adds no row. `adminStoreContract` checks both.
