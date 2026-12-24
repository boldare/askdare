---
'@boldare/askdare': minor
---

`askdare doctor` checks where handoffs go: an `onHandoff` transport may have `diagnose({ signal })`, as the stores do, and each bot that uses it shows up to three of its findings. `hubspotHandoff()` and `zendeskHandoff()` have one. Any function still works as `onHandoff`. New types in `./next`: `HandoffTransport` and `HandoffCheck`.
