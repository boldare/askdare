---
'@boldare/askdare': minor
---

A bot can list up to 8 more looks besides its own in `widget.themes`: a preset, a theme from `defineTheme`, or `{ theme, css }`, whose `css` replaces `widget.css` for that look. Names are 1 to 32 characters of `a-z`, `0-9` and `-`; `default` is the bot's own look. A look is visual only: texts, the avatar and the default color scheme stay the bot's (ADR-0041).

The chat route serves each look: `GET /theme/<bot>.css?theme=<name>` (both scopes, `404` for a name the bot doesn't list), the chat page with `?theme=<name>&scheme=<auto|light|dark>` (an unknown look shows the bot's own), and the redirect to a bot's `embedPath` forwards both. The configuration of a bot with looks lists them in `themes`, each with its preset, variants and stylesheet, and `widget.js` carries each look's launcher colors, about 66 bytes per look. A bot without `themes` behaves as before.

The iframe's theme stylesheet now carries both color schemes, chosen by `data-ask-scheme` on `<html>`, so every bot's stylesheet changes once and cached copies are fetched again. Colors don't change. Inside a page, a bot with several looks keys each look's rules by `data-ask-theme`.
