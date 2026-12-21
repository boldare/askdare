---
'@boldare/askdare-slack': minor
---

New option `avatars` (default `false`): with `avatars: true` and the `users:read` scope, each person's Slack picture (its 72 px size) is read with the same `users.info` call and hour as their name and shown next to their replies, for a bot with `handoff.live.names`, in place of their initials. Only pictures on Slack's own servers (`*.slack-edge.com`) are sent; Slack's default Gravatar pictures are left out. The visitor's browser loads the picture from Slack, which then sees the visitor's IP address: turn it on when your privacy notice covers it. A chat in your own page with its own Content Security Policy needs `img-src https://*.slack-edge.com`.
