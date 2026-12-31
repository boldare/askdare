---
'@boldare/askdare': minor
---

The admin console shows when messages were written (ADR-0058).

- History messages carry an optional `at`, in epoch milliseconds, from the time the conversation store wrote them. It comes in `POST /history`, with a person's messages in `POST /live` and in the console's threads. It is absent when the store doesn't know, as with OpenAI Conversations, so a reloaded message there has no time. Older clients ignore it.
- The Live view and the review of a conversation show a separator per day ("Today", "Yesterday", then the date) and one time under each group of messages one author wrote within five minutes. The full date and time show on hover, focus or a tap, until Escape, and screen readers read them from the time itself. Nothing about times is announced. The review no longer prints a date beside each visitor's message.
- `admin.console.times` sets where and how. It takes `true`, `false`, `'live'`, `'all'` or an object with `show` (`'all'` by default in the console, `'live'` or `false`), `messages` (`'group'`, `'each'`, `'hover'` or `false`), `days`, `groupMinutes` (1 to 60, default 5) and `clock` (`'auto'`, `'12h'` or `'24h'`). Its type is `MessageTimes`, from `@boldare/askdare` and `@boldare/askdare/next`. An unknown key or a value out of range stops the route from loading, with the option's name.
