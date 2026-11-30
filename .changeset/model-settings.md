---
"@boldare/askdare": minor
---

A bot can set its model's reasoning effort and verbosity next to the model ID (ADR-0036):

```ts
defineBot({
  id: 'support',
  model: {
    id: process.env.ASKDARE_MODEL!,
    reasoning: { effort: 'low' },
    verbosity: 'low',
  },
  instructions: '…',
});
```

Every model call of the bot sends them: each step of a turn, the last one included, and compaction, so the prompt cache holds. The effort takes `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, and verbosity `low`, `medium` or `high`; a typo fails at startup with the field's path. Which values a model takes depends on the model: `npx @boldare/askdare doctor` sends the settings in its dry request and names a value the model rejects, and warns when the effort is `high` or above with `limits.maxOutputTokens` under 4,096. In production, a rejected setting answers `bot_unavailable`, logged as `model_setting_rejected` with the setting's name. The admin console shows the settings with the bot's configuration.

Nothing changes on upgrade: a string `model` sends neither setting, as before, and askdare has no default for either. The new types `BotModel`, `ReasoningEffort` and `Verbosity` are exported from `@boldare/askdare`.
