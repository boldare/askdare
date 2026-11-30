---
"@boldare/askdare": minor
---

The admin console has roles and a bot scope (ADR-0034). `admin.console.allow` also takes a map from each user to a role, `viewer`, `reviewer`, `developer` or `owner`, or to `{ role, bots }` to limit them to some bots:

```ts
console: {
  allow: {
    user_1: 'owner',
    user_2: { role: 'reviewer', bots: ['support'] },
    user_3: 'viewer',
  },
},
```

A `viewer` sees the dashboard's daily totals only; a `reviewer` also the conversations, transcripts, comments and the bots' configuration; a `developer` also runs `doctor` and the playground; an `owner` also erases. A user limited to some bots sees only those bots' configuration, records and totals. askdare checks the role and the bots on every request, and the page hides what a role can't use; a refused request answers `404`. Changing a user's role or bots ends their sessions at their next request.

Nothing changes on upgrade: a list such as `['user_1']` still works and makes each user a `developer` on every bot, everything the console allowed before, and `ADMIN_SECRET` signs in as an `owner`. An unknown role, `bots: []` or an unknown key in a user is a setup error on the console's first request.

For add-on authors: `AdminDashboard` gains `roles`, the least role of each handler (an action it doesn't name needs `owner`), and `AdminDashboardRequest.store` is now the admin store's reads only (`days`, `conversations`, `ratings`, `transcript`), limited to the user's bots. The new `AdminRole` type is exported from `@boldare/askdare`, and `ChatHandlerAdminUser` from `@boldare/askdare/next`. Upgrade `@boldare/askdare-admin` with it: an older dashboard declares no roles, so only owners could use it.
