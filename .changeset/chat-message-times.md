---
'@boldare/askdare': minor
---

askdare's own chat shows when messages were written (ADR-0058): in the widget, inside a page, on a bot's own embed page and with the headless parts.

- By default the messages of a live chat show times, from the request on. A separator names each day ("Today", "Yesterday", then the date, in the visitor's language), unless every message is from today. One small time goes under the last message of each group that one author wrote within five minutes. The full date and time show on hover, focus or a tap, until Escape, and screen readers read them from the time itself. Nothing about times is announced. Other messages show no time unless the bot asks for it. To keep the chat as before, set `widget.times: false`.
- `widget.times` in `defineBot` sets where and how. It takes `true`, `false`, `'live'`, `'all'` or an object with `show` (`'live'` by default, `'all'` or `false`), `messages` (`'group'`, `'each'`, `'hover'` or `false`), `days` (`true` by default), `groupMinutes` (1 to 60, default 5) and `clock` (`'auto'`, `'12h'` or `'24h'`). `clock` also sets the time on a live chat's lines. An unknown key or a value out of range stops `defineBot` with the option's name.
- Times come from the conversation store. A message sent or received in the open page takes the page's clock until the history has one. On OpenAI Conversations a reloaded message has no time.
- New parts: `message-time` (with the full date in `data-full`, and `data-hover` for `messages: 'hover'`), `day` and `day-label`. They take the theme's muted text and border colours.
- New in `@boldare/askdare/react`: `MessageTime` and `Day`, with `MessageTimeProps` and `DayProps`. Each takes a function for its content. `ChatMessage` gains `at` and `ChatWidget` gains `times`.
