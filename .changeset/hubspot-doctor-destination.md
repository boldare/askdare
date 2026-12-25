---
'@boldare/askdare-hubspot': patch
---

`askdare doctor` now also checks where HubSpot tickets go: that the pipeline has the status they start in, and, when `owner` is set and the key may read owners, that the owner exists. Before, a wrong `pipeline`, `stage` or `owner` showed only when a visitor's request failed.
