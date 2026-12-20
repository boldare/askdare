---
'@boldare/askdare': minor
---

`askdare('configure')` takes `theme` and `colorScheme` (ADR-0041). `theme` is one of the bot's looks from `widget.themes`, or `'default'` for its own; `colorScheme` is `'auto'`, `'light'` or `'dark'`, for example from a site's own dark-mode switch. The launcher repaints at once, even before the chat is opened, a connected chat is asked to switch in place, keeping the conversation, and a chat opened later loads in that look. Each is applied on its own, so a call with only them keeps the greeting, starters and context set before. A name the bot doesn't list, or another scheme, keeps the current look and logs a console warning. Nothing is stored: a page that remembers a visitor's choice calls `configure` on every load.
