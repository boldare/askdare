# Themes

The widget comes with four looks, each in light and dark. Pick one, adjust it, or build your own on top of one. The decisions behind this are in [ADR-0008](adr/0008-ui-customization-and-themes.md).

## Pick a preset

```ts
defineBot({
  // …
  widget: {
    title: 'Brightloop assistant',
    subtitle: 'Answers from our help center',
    greeting: 'Hi! How can I help?',
    starters: ['What does the Business plan include?', 'What are your support hours?'],
    theme: 'sage', // aura (default), halo, sage, care
    colorScheme: 'auto', // or 'light', 'dark'
  },
});
```

| Preset | Character | Welcome | Launcher | Fonts |
| --- | --- | --- | --- | --- |
| **Aura** (default) | Soft glass for AI products in Boldare's colors: an airy pastel field, a glossy bubble with its reflection, a two-weight headline (`**bold**` words in the greeting), a card composer with a Send pill | Centred greeting with pill suggestions | Orb | Plus Jakarta Sans |
| **Halo** | Clean and friendly: white into ice blue, a frosted orb in rings of light, a bold question, a round field with a soft blue mic | Centred greeting with pill suggestions | Orb | Geist |
| **Sage** | A calm companion: sage and mint, light type, a mint bubble for the assistant, black pill buttons, the mic beside the field | Persona card with an "Online" pill | Pill with avatar and label | Geist |
| **Care** | Trust first: indigo and lavender, larger hyperlegible type, AAA text contrast | Opening message with a checklist | Pill with label | Atkinson Hyperlegible Next |

`starters` are clickable suggestions (up to 4). `avatar` is the assistant's picture: a path on your app such as `/avatar.png`, or a small PNG, JPEG, WebP or GIF data URL. `launcherLabel` is the text of the pill launcher (default "Ask us").

To compare them, run the demo site from the repository (`site/`) with `ASKDARE_GALLERY=1` and open `/gallery`: every state of the widget (welcome, conversation, streaming, attachments, error, listening, ratings, reply options in both places) in any preset, scheme and width. The site's home page shows the same assistant in each preset: switch the theme and show the chat as a bubble or inside the page.

## Adjust a preset

```ts
import { defineTheme } from '@boldare/askdare';

export const brand = defineTheme({
  extends: 'aura',
  accent: '#a8875c', // buttons, links and your own messages; text on it is picked for contrast
  tokens: { radius: '12px' },
  dark: { accent: '#d4b48a' },
  variants: { launcher: 'pill', avatar: 'initials' },
});

defineBot({ /* … */ widget: { theme: brand } });
```

`defineTheme` validates once, so several bots can share a theme. In development, a theme whose colors are hard to read logs a warning with the failing pairs and their contrast ratios.

### Tokens

Each token is a CSS variable, set per bot from its theme. Colors are hex.

| Token | Variable | Used for |
| --- | --- | --- |
| `accent`, `onAccent` | `--ask-color-accent`, `--ask-color-on-accent` | Buttons, links, focus ring, and the text on them |
| `background` | `--ask-color-background` | Panel |
| `surface` | `--ask-color-surface` | Assistant bubbles, cards, chips |
| `text`, `muted` | `--ask-color-text`, `--ask-color-muted` | Text, secondary text, such as [message times](styling.md#message-times) and day labels |
| `border` | `--ask-color-border` | Hairlines, such as the lines of a day's separator (alpha allowed: `#rrggbbaa`) |
| `danger`, `success` | `--ask-color-danger`, `--ask-color-success` | Errors, checks |
| `userBubble`, `onUserBubble` | `--ask-color-user-bubble`, `--ask-color-on-user-bubble` | The visitor's messages |
| `backdrop` | `--ask-backdrop` | Background behind the panel, such as a gradient, or `none` |
| `orb` | `--ask-orb` | Paint of the orb avatar and launcher |
| `fontFamily`, `headingFamily` | `--ask-font-family`, `--ask-font-family-heading` | Text and headings |
| `fontSize` | `--ask-font-size` | Base size, 13px to 20px |
| `radius` | `--ask-radius` | Corner radius, 0px to 32px |

CSS values (`backdrop`, `orb`) may not contain `url()`, braces, semicolons or backslashes: they are written into a stylesheet.

### Variants

| Variant | Values |
| --- | --- |
| `avatar` | `orb`, `icon`, `initials`, `none` (a configured `avatar` picture wins) |
| `welcome` | `hero`, `persona`, `intro` |
| `launcher` | `orb`, `circle`, `pill` |
| `bubbles` | `filled`, `plain` |
| `surface` | `solid`, `glass` |
| `density` | `comfortable`, `compact` |
| `composer` | `outline`, `gradient` |
| `replies` | `answer` (default): the latest answer's [reply options](reply-options.md) under it; `composer`: in one row above the message field that scrolls sideways |

Variants are set as attributes on the iframe document (`data-ask-welcome="persona"` and so on), so your own CSS can target them too.

## Example: a theme in your brand

The demo site's BLDR theme puts the chat in Boldare's style: ink and light grey, heavy type, square corners, and yellow buttons with a hard ink shadow. It takes three steps, all on the public API. Try it on the home page: pick the yellow diamond in the dock at the bottom.

**1. Tokens and variants** set the colors, type and shapes. Start from the preset closest to your brand and override what differs:

```ts
import { defineTheme } from '@boldare/askdare';

export const bldr = defineTheme({
  extends: 'halo',
  tokens: {
    accent: '#242424',
    onAccent: '#ffffff',
    background: '#f1f1f1',
    surface: '#ffffff',
    text: '#242424',
    muted: '#4f4f4f',
    border: '#24242433',
    userBubble: '#242424',
    onUserBubble: '#ffffff',
    backdrop: 'none',
    orb: 'radial-gradient(circle at 35% 30%, #fff7c2 0%, #f2da3a 50%, #c4ac12 100%)',
    // Aura's font: it ships with the library, so the chat can use it in any theme.
    fontFamily: '"Plus Jakarta Sans Variable", system-ui, sans-serif',
    headingFamily: '"Plus Jakarta Sans Variable", system-ui, sans-serif',
    radius: '0px',
  },
  variants: { avatar: 'initials', launcher: 'pill', surface: 'solid', composer: 'outline' },
});
```

**2. Your own CSS** in `widget.css` adds what tokens can't: the dark header, the yellow highlight in the greeting, and hard shadows that buttons press into. Select parts by `data-ask-part` ([Styling](styling.md#2-your-own-css)):

```ts
const BLDR_CSS = `
  [data-ask-part="header"] { background: #242424; color: #fff; border-bottom: 0; }
  [data-ask-part="subtitle"] { color: #c9c9c9; }
  [data-ask-part="header"] button { color: #fff; }
  [data-ask-part="avatar"] { border-radius: 0; background: #f2da3a; color: #242424; font-weight: 800; }
  [data-ask-part="greeting"] strong { padding: 0 0.15em; background: #f2da3a; box-decoration-break: clone; }
  [data-ask-part="starter"] {
    border: 2px solid #242424; border-radius: 0; background: #fff; box-shadow: -4px 4px 0 #242424;
  }
  [data-ask-part="starter"]:hover:not(:disabled) {
    transform: translate(2px, -2px); box-shadow: -6px 6px 0 #242424;
  }
  [data-ask-part="message"][data-role="assistant"] [data-ask-part="bubble"] { border: 2px solid #242424; }
  [data-ask-part="composer-box"] { border: 2px solid #242424; border-radius: 0; box-shadow: none; }
  [data-ask-part="send"] {
    border: 2px solid #242424; border-radius: 0; background: #f2da3a; color: #242424;
    box-shadow: -3px 3px 0 #242424;
  }
`;

defineBot({
  // …
  widget: {
    theme: bldr,
    css: BLDR_CSS,
    greeting: 'Your **AI partner** for Brightloop questions', // **bold** gets the yellow highlight
    launcherLabel: 'Ask Boldare',
  },
});
```

**3. The chat button** is on your page, not in the chat, so style it with your page's CSS through `::part(launcher)`. See "The launcher" in [Styling](styling.md#2-your-own-css):

```css
[data-askdare="bldr"]::part(launcher) {
  border: 2px solid #242424;
  border-radius: 0;
  background: #f2da3a;
  color: #242424;
  box-shadow: -4px 4px 0 #242424;
}
```

Check the result in both color schemes, or set `colorScheme: 'light'` as BLDR does when you style only one. In development, `defineTheme` warns about color pairs that are hard to read; it can't check colors in your own CSS, so check those yourself.

## Several looks for one bot

One bot can have up to 8 looks besides its own, listed in `widget.themes`. A page switches between them while the session, the conversation and an answer under way go on: to follow the site's own dark-mode switch, or for one assistant that wears several brands ([ADR-0041](adr/0041-runtime-themes.md)).

```ts
const SHARED_CSS = '[data-ask-part="bubble"] { border-radius: 6px; }';

export const support = defineBot({
  id: 'support',
  // …
  widget: {
    theme: 'aura', // the bot's own look, named `default`
    css: SHARED_CSS,
    themes: {
      sage: 'sage', // a preset
      partner: defineTheme({ extends: 'care', accent: '#4f46e5' }),
      bldr: { theme: bldr, css: SHARED_CSS + BLDR_CSS }, // a theme with its own CSS
    },
  },
});
```

- **Names** are 1 to 32 characters of `a-z`, `0-9` and `-`. `default` is the bot's own look, `widget.theme` with `widget.css`, so you can't use it in `themes`.
- **An entry** is a preset name, a theme from `defineTheme`, or `{ theme, css }`.
- **A look's `css` replaces `widget.css`** for that look. Without one, the look uses `widget.css`. Join the rules several looks share in code, as above, so no look gets rules written for another.
- **A look is visual only:** tokens, variants and CSS. The texts, the avatar, the greeting next to the launcher and the default color scheme stay the bot's. Pass a different `greeting` in the same `configure` call if a look needs one.
- **Each look costs every page about 66 bytes,** gzipped, in `widget.js`: the launcher's colors for each look come with it, so a switch repaints the launcher at once. A look's stylesheet is fetched only when a page switches to it.
- In development, each customized look gets the same contrast warnings as `widget.theme`.

The chat route serves each look as its own stylesheet, `/api/chat/theme/<bot>.css?theme=<name>`, and opens the chat in a look with `?theme=<name>&scheme=<auto|light|dark>` on its page. A look the bot doesn't list answers `404` as a stylesheet, and shows the bot's own look as a page. The look never reaches the model, the reports or the console's records; the console's Bots view lists the names.

In a chat inside a page, `DefaultChat` and `Theme` take the look's name as `theme` ([React: switching looks](react.md#switching-looks)); askdare's iframe and your own page in it (`EmbedRoot`) switch in place when the embedding page asks.

## Fonts

Fonts are OFL-licensed and served by your app, never from a CDN. A browser downloads only the fonts the chosen preset renders, and only the Latin Extended file when the text needs it (Polish, for example): at most about 80 KB per preset.

## How it is served

- The theme is a small stylesheet per bot and look, `/api/chat/theme/<bot>.css`, with a content hash in its URL, so the first paint already has the right colors. The iframe's CSP forbids inline styles. It carries both color schemes, chosen by `data-ask-scheme` on `<html>`, so switching the scheme needs no new stylesheet.
- The launcher on the host page follows the theme: load the script as `widget.js?bot=<id>` and the server includes that bot's launcher look (colors, label, avatar path; public configuration) in it. `data-bot` on the tag still works, with the default launcher.
