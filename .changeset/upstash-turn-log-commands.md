---
'@boldare/askdare-upstash': patch
---

The README and the `pollMs` comment of `upstashTurnLog()` now say what a waiting reader costs. Upstash bills each check as three commands, not one, so a visitor resuming a running answer uses about 20 commands a second at the default interval. Nothing changes in the code.
