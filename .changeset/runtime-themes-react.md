---
'@boldare/askdare': minor
---

`Theme` and `DefaultChat` take `theme`, one of the bot's looks by name (`widget.themes`) or `default`, and switch to it in place: the conversation, the draft and an answer under way go on. The look switches once its stylesheet has loaded, and until then the old look stays on screen while the chat keeps rendering. A name the bot doesn't list shows its own look and warns in development. For a bot with several looks, the theme root carries `data-ask-theme="<name>"`, and `useChat().bot.preset` and `bot.variants` describe the look on screen, so the default look's markup and your own components follow it (ADR-0041).

askdare's iframe and your own page in it (`EmbedRoot`) switch look and color scheme in place when the embedding page asks for them, with no reload: the scheme at once, the look once its stylesheet has loaded. A `theme` or `colorScheme` prop on `Theme` inside `EmbedRoot` wins over what the page asks for.
