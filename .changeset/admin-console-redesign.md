---
'@boldare/askdare': minor
---

The admin console has askdare's own look: the site's palette and Plus Jakarta Sans (served by the chat route itself), light and dark, from a 360 px phone up, with keyboard focus and screen reader landmarks checked against WCAG 2.2 AA.

- **Bots:** one bot at a time, picked from a list, with its key facts at the top, its instructions, and its settings in sections you open. Fields the configuration gains later show up in their own section.
- **Doctor:** shows each bot's checks as soon as it is checked, with progress, and the store checks once instead of under every bot.
- **Playground:** answers render as the chat renders them, through its sanitized Markdown (no raw HTML, safe links only, no images), with their sources, tools, suggested replies and the bot's greeting and starters.
- **Conversations:** filters for visitors or the playground and for 👎 ratings, more pages, and a review beside the list that renders answers the same way and shows where a handoff or a form happened.
- **Sign-in:** clearer messages for a wrong secret, a sign-in link that didn't work, too many attempts and an ended session, without saying anything about the secret.

The console's Content Security Policy adds `font-src 'self'` for the font. The Markdown renderer loads only when the first answer shows, so the page itself stays within the console's 30 KB budget.
