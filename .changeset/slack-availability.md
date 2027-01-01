---
'@boldare/askdare-slack': minor
---

New `slackAvailability()`: live chat only while people you choose are active in Slack. It returns a function for a bot's `handoff.available`. While none of them is active, the chat offers what it offers when nobody is available: the bot's form as a message to leave, or the `unavailable` text.

```ts
defineBot({
  // …
  handoff: {
    form: 'handoff',
    live: true,
    available: slackAvailability({
      token: process.env.SLACK_BOT_TOKEN ?? '',
      people: ['U0123ABCD', 'U0456EFGH'],
    }),
  },
});
```

- `people`: 1 to 20 Slack member IDs, or a function of the bot's ID that returns them.
- `doNotDisturb`: `'ignore'` (default) or `'unavailable'`, which doesn't count a person inside their notification schedule. Needs the `dnd:read` scope.
- `whenUnknown`: `'unavailable'` (default) or `'available'`. The answer when nobody is known to be active and Slack failed or was too slow.
- `cacheSeconds`: 10 to 600, default 60. How long each person's answer is kept.

It asks Slack's `users.getPresence` for each person, which needs the `users:read` scope. Reinstall the Slack app after adding a scope. A setup mistake such as a missing scope is logged once per Slack error code, without the token or anyone's ID. Bots without it behave as before.
