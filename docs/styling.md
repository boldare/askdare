# Styling and customization

Five levels, each with more freedom than the last ([ADR-0008](adr/0008-ui-customization-and-themes.md)). Streaming, security and limits stay in the library whatever you change.

| Level | How | For |
| --- | --- | --- |
| 1. Configuration | `widget: { … }` in `defineBot` | Texts, language, theme, suggestions, avatar, disclosure |
| 2. Your own CSS | `widget.css`, plus `::part()` for the launcher | Any look, on top of the parts and tokens below |
| 3. Page JavaScript | `askdare(…)` and attributes on the script tag | Your own button, the chat inside your page, per-page texts and context |
| 4. React | `@boldare/askdare/react` | The chat as components of your own Next.js app, with the default look or your own markup: see [React](react.md) |
| 5. Your copy of the components | `npx @boldare/askdare add ui` | Changing the default components themselves |

## 1. Configuration

```ts
defineBot({
  // …
  widget: {
    title: 'Brightloop assistant',
    subtitle: 'Answers from our help center',
    greeting: 'Hi! How can I help?',
    starters: ['What does the Business plan include?'],
    avatar: '/assistant.png',
    locale: 'auto', // the page's language, else the visitor's browser
    texts: { 'composer.placeholder': 'Ask about plans, support or security…' },
    disclosure: { privacyUrl: 'https://www.example.com/privacy' },
    theme: 'aura', // see docs/themes.md
    colorScheme: 'auto',
  },
});
```

- **Language.** Texts ship in English, Czech, German, Spanish, French, Italian and Polish. `locale: 'auto'` follows the `lang` of the page that embeds the chat, else the visitor's browser; any other language shows English unless you set `texts`. The locale is also the default answer language.
- **Bold words.** In a greeting, `**words**` are shown in bold. Aura uses this for its two-weight headline.
- **Texts.** Every text has a key; `texts` overrides any of them. `title`, `greeting`, `placeholder` and `launcherLabel` are shortcuts for `header.title`, `welcome.greeting`, `composer.placeholder` and `launcher.label`, and a configured text is used in every language. The full list, with plurals and how to add a language, is in [Texts](texts.md); the keys are public API.
- **Disclosure.** By default the chat says, under the message field, that the visitor is talking to an AI (EU AI Act, art. 50). Add `privacyUrl` for a link to your privacy policy. `disclosure: false` hides it; only do that when your page already says so.
- **Times.** By default a live chat's messages show when they were written, from the request on: a small time under each group and a separator per day. `times` sets where and how, such as `times: 'all'` for every message or `times: false` for none. The options are in [Configuration](configuration.md#widget), and how they look in [Message times](#message-times).

## 2. Your own CSS

```ts
widget: {
  css: `
    [data-ask-part="bubble"] { border-radius: 6px; }
    [data-ask-part="message"][data-role="user"] [data-ask-part="bubble"] { font-weight: 500; }
    :root { --ask-color-accent: #0f766e; }
  `,
}
```

Your CSS loads after the theme. The library's styles are in `@layer askdare`, so yours wins without `!important`. The chat's Content Security Policy still applies: images load only from your app or as `data:` and `blob:` URLs, and fonts only from your app.

A full example is the demo site's BLDR theme, in Boldare's style: `defineTheme` over Halo for colors, type and square corners, a few lines of `widget.css` for the hard shadows and highlights, and `::part(launcher)` on the page for the button. The code is in [Themes: a theme in your brand](themes.md#example-a-theme-in-your-brand).

**Tokens:** the `--ask-*` variables listed in [Themes](themes.md#tokens). Only those are public API. The chat's stylesheet also defines the variables below; they are internal and can change in any release, so don't build on them.

| Internal variable | What it holds |
| --- | --- |
| `--ask-space` | The spacing unit: 8px, or 6px with the `compact` density |
| `--ask-radius-small` | A smaller radius, 0.6 × `--ask-radius` |
| `--ask-shadow` | The shadow of raised elements, mixed from `--ask-color-text` |
| `--ask-ring` | The ring around the focused message field, mixed from `--ask-color-accent` |
| `--ask-glass` | The translucent surface of the `glass` variant, mixed from `--ask-color-surface` |
| `--ask-ease` | The easing curve of transitions |
| `--ask-level` | The microphone level while recording, set by the chat |
| `--ask-aura-gradient-end` | Where Aura's gradient on the visitor's bubbles and the send button ends |

The launcher's short variables on your page (`--a`, `--o` and the like) are internal too.

**Parts** (`[data-ask-part="…"]`, public API): `panel`, `header`, `identity`, `identity-text`, `title`, `subtitle`, `actions`, `new-conversation`, `close`, `avatar`, `orb`, `messages`, `announcement` (visually hidden: it tells screen readers that an answer finished, that a person replied or a live chat changed, or that earlier messages loaded), `load-earlier` (at the top of a long conversation), `welcome`, `greeting`, `starters`, `starter`, `persona`, `persona-name`, `presence`, `intro`, `intro-card`, `message`, `message-body`, `author` (who wrote a person's message in a [live chat](handoff.md#live-chat): their name, or `handoff.person`), `bubble`, `notice` (a line across the conversation when a live chat changes, after the message it followed: muted text between two hairlines of `--ask-color-border`) and its `notice-time`, [message times](#message-times): `message-time` (a `<time>` under a message, outside its bubble), `day` (a separator above a day's first message) and its `day-label`, `image-alt`, `typing`, `citations`, `citation`, `attachments-note`, the rating of an answer: `feedback`, `feedback-button`, `feedback-comment`, `feedback-comment-input`, `feedback-comment-actions`, `feedback-skip`, `feedback-send`, the options under the latest answer: `replies`, `reply`, the cards of an answer's tools: `tool-results`, `tool-result`, a handoff to a person: `handoff` (the "Talk to a person" button), `handoff-status` (with `data-state`) and `handoff-link` (the site's link while nobody is available, on its own line after the status or a form for a message), a tool call to approve under an answer: `tool-approval` (its first `p` is the summary, a `[role="status"]` the outcome once answered), `approve`, `decline`, then `status`, the human check (`human-check`, for a bot with `security.humanVerifier`), `error`, `composer`, `composer-box`, `input`, `attach`, `voice`, `send`, `attachments`, `message-attachments`, `attachment`, `attachment-preview`, `attachment-badge`, `attachment-name`, `attachment-status`, `attachment-remove`, `recorder`, `recorder-level`, `recorder-label`, `recorder-time`, `recorder-cancel`, `recorder-done`, `send-label` (shown by Aura), `disclosure`, and the question before a new conversation: `confirm-backdrop`, `confirm`, `confirm-icon`, `confirm-text`, `confirm-actions`, `confirm-cancel`, `confirm-accept`.

`identity-text` holds the title and subtitle in the header. `image-alt` stands in for an image in a reply: the chat never loads images that the model writes, so it shows their alt text in brackets.

**States** are attributes on the parts:

| Part | Attribute | Values |
| --- | --- | --- |
| `panel` | `data-busy` | Present while the assistant answers or a dictation runs |
| `panel` | `data-dragging` | Present while files are dragged over the chat (only when the bot accepts attachments) |
| `message` | `data-role` | `user`, `assistant` |
| `message` | `data-status` | `streaming`, `done`, `error` |
| `message` | `data-author` | `person` on a person's message in a [live chat](handoff.md#live-chat) (`data-role` is `assistant`); absent on the bot's answers |
| `message` | `ai-disclosure` | `ai-autonomous` on an answer the model wrote, unless the bot has [`transparency.marking: false`](configuration.md#transparency) |
| `attachment` | `data-status` | `uploading`, `ready`, `error`, on files not sent yet; absent in sent messages |
| `attachment` | `data-kind` | `image`, `pdf`; absent until the chat has recognized the file |
| `recorder` | `data-state` | `recording`, `transcribing` |
| `feedback-button` | `data-rating` | `up`, `down`; `aria-pressed="true"` on the visitor's rating |
| `tool-result` | `data-ask-tool` | The name of the tool whose card it holds |
| `tool-approval` | `data-state` | `pending`, `approved`, `declined`, `expired`; `approve` and `decline` are `disabled` while a turn runs and once it is answered |
| `load-earlier` | `data-loading` | Present while the older messages load |
| `replies` | `data-placement` | `composer` on the row above the message field (variant `replies: 'composer'`); absent under an answer |
| `avatar` | `data-kind` | `orb`, `icon`, `initials`, `image` |
| `avatar` | `data-author` | `person` next to a person's message in a live chat: their picture, their initials on a tint of `--ask-color-accent`, or a person icon; absent on the assistant's |
| `notice` | `data-state` | `waiting`, `live`, `ended`, `missed` |
| `message-time` | `data-full` | The full date and time, as the default look shows it on hover and focus |
| `message-time` | `data-dismissed` | In the default look, after Escape hid the full date, until the pointer and the focus leave the time |
| `message-time` | `data-hover` | Present with `times: { messages: 'hover' }`: the default look shows the time only while its message is pointed at or focused |
| `disclosure` | `data-state` | `live` while a person writes in a live chat, when it says `handoff.live` with a green dot |
| `avatar` | `data-size` | `small` in the header, next to the assistant's messages and in the `intro` welcome; `large` in the `hero` and `persona` welcome |
| `welcome` | `data-layout` | `hero`, `persona`, `intro` |

Select a present-or-absent attribute by its name alone, such as `[data-ask-part="panel"][data-dragging]`.

**Variants** of the theme are attributes on `<html>`: `data-ask-preset`, `data-ask-scheme`, `data-ask-avatar`, `data-ask-welcome`, `data-ask-launcher`, `data-ask-bubbles`, `data-ask-surface`, `data-ask-density`, `data-ask-composer`.

**The launcher** follows the theme's `launcher` variant: `circle` is a chat icon, `pill` the bot's picture or initials with its label, and `orb` the theme's orb with its label (Aura and Halo). The label is `launcherLabel`. It lives in a shadow root on your page. Style it from your own CSS with `::part`:

```css
[data-askdare]::part(launcher) { right: 32px; bottom: 32px; }
[data-askdare]::part(panel) { border-radius: 8px; }
```

The shadow root has five parts: `launcher`, `launcher-label` (the label beside the orb or picture, in the `pill` and `orb` launchers), `greeting` (the [greeting next to the launcher](embedding.md#a-greeting-and-an-unread-badge)), `panel` (the dialog that holds the chat) and `unavailable` (the notice in the panel when the chat doesn't load). The unread badge is `::part(launcher)::after`. The element that holds the shadow root has `data-askdare` set to the bot ID, so `[data-askdare="support"]::part(launcher)` styles one bot's launcher only.

On a phone, a labelled launcher can cover the page's text. To show only the orb or picture there, hide the label and even out the padding; the button keeps its name for screen readers:

```css
@media (max-width: 600px) {
  [data-askdare]::part(launcher-label) { display: none; }
  [data-askdare]::part(launcher) { padding: 0 6px; }
}
```

### Message times

Times ([ADR-0058](adr/0058-message-times.md)) are small text in `--ask-color-muted` under a message, on its side, and a day's separator is its label between hairlines of `--ask-color-border`. "Today" and "Yesterday" come from the browser, in the visitor's language. A time holds the full date and time for screen readers, and the default look shows it on hover, focus or a tap, until Escape. Nothing about times is announced. Three recipes on the public parts and tokens:

```ts
// Times inside the bubble, in its bottom corner, under every message.
widget: {
  times: { messages: 'each' },
  css: `
    [data-ask-part="message-body"]:has([data-ask-part="message-time"]) > [data-ask-part="bubble"] {
      padding-bottom: 26px;
    }
    [data-ask-part="message-time"] { margin-top: -30px; padding-inline: 14px; }
    [data-ask-part="message"][data-role="user"] [data-ask-part="message-time"] {
      color: var(--ask-color-on-user-bubble);
    }
  `,
}
```

```ts
// Times beside the message, at its end, as some chat apps show them.
widget: {
  css: `
    [data-ask-part="message"] { position: relative; }
    [data-ask-part="message-time"] { position: absolute; inset-inline-start: 100%; bottom: 0; margin-inline-start: 8px; }
    [data-ask-part="message"][data-role="user"] [data-ask-part="message-time"] { inset-inline: auto 100%; margin-inline: 0 8px; }
  `,
}
```

```ts
// Only the separators between days, with no time under messages.
widget: { times: { show: 'all', messages: false } }
```

The first recipe suits messages whose time comes right after the bubble, so answers with sources or cards need a rule of their own. Check it against each look you use: the time must keep its contrast on the bubble's color.

### Brand fonts

The chat's Content Security Policy allows fonts and stylesheets only from your app's own origin (`font-src 'self'`, `style-src 'self'`). So:

- Serve the font files from your app, for example from `public/fonts/` in Next.js.
- Declare them with `@font-face` in `widget.css`. Use a path that starts with `/`: `widget.css` is served from under the chat's base path, so a relative URL would point there.
- Fonts and stylesheets from other origins, such as a font CDN, are blocked, and so are fonts in `data:` URLs.

```ts
widget: {
  css: `
    @font-face {
      font-family: "Brand Sans";
      src: url("/fonts/brand-sans.woff2") format("woff2");
      font-display: swap;
    }
    :root {
      --ask-font-family: "Brand Sans", system-ui, sans-serif;
      --ask-font-family-heading: "Brand Sans", system-ui, sans-serif;
    }
  `,
}
```

Every preset sets both font tokens, so set both. You can also set them as the `fontFamily` and `headingFamily` tokens of a theme ([Themes](themes.md#adjust-a-preset)) and keep only the `@font-face` rule in `widget.css`. The launcher is on your page, not in the chat, so it can use your page's fonts through `::part(launcher)`.

## 3. Page JavaScript

```html
<!-- Your own button instead of the launcher -->
<button onclick="askdare('open')">Chat with us</button>
<script src="https://app.example.com/api/chat/widget.js?bot=support" data-launcher="none" async></script>

<!-- The chat inside your page -->
<div id="chat" style="height: 600px"></div>
<script src="https://app.example.com/api/chat/widget.js?bot=support" data-mode="inline" data-target="#chat" async></script>
```

| Call | Effect |
| --- | --- |
| `askdare('open')`, `askdare('close')`, `askdare('toggle')` | Shows or hides the chat. Closing returns focus to whatever opened it. |
| `askdare('identify', token)` | Signs the visitor in with a token from your backend, or out with `null`; see [Signed-in visitors](identity.md). |
| `askdare('configure', { greeting, starters, context, locale, theme, colorScheme })` | Per-page greeting and suggestions, `context`: a short description of the page (up to 1000 characters) for the assistant, `locale`: the chat's language, for a bot with `locale: 'auto'`, `theme`: one of the bot's looks, and `colorScheme`: `'auto'`, `'light'` or `'dark'`. |
| `askdare('on', type, listener)`, `askdare('off', type, listener)` | Listens to what happens in the chat, such as a message sent or an answer rated, for analytics. Metadata only; see [Chat events](events.md). |

`configure` accepts only those six fields: never the model, instructions or tools. The context is off unless the bot opts in with `pageContext: true` in `defineBot`. It then travels with the visitor's message, as a marked part of their own turn: anyone can set it from their browser, so it gets no more trust than what the visitor types, and it never becomes part of the bot's instructions. It is sent again only when it changes, and the visitor's history doesn't show it. Define the small queue first, then call it any time:

```html
<script>
  // Safe to call before the script has loaded: calls queue up and run once it is ready.
  window.askdare = window.askdare || function () {
    (window.askdare.q = window.askdare.q || []).push(arguments);
  };
  askdare('configure', {
    greeting: 'Questions about our prices?',
    starters: ['How much is the Business plan?'],
    context: 'Pricing page listing the Free, Team and Business plans.',
  });
</script>
<script src="https://app.example.com/api/chat/widget.js?bot=support" async></script>
```

`locale` is a BCP 47 tag, such as `'pl'`, and the server checks it against the bot like any language. It switches the chat to that language in place and keeps the conversation; a call with only `locale` leaves the greeting, suggestions and context as they were. To follow your page's `<html lang>` instead, add `data-follow-lang` to the script tag. See [Texts](texts.md#switching-the-language-on-the-page).

`theme` picks one of the bot's looks by name, among those in `widget.themes`, or `'default'` for its own ([Themes](themes.md#several-looks-for-one-bot)); `colorScheme` overrides the bot's color scheme, for example from your site's dark-mode switch. The launcher repaints at once, an open chat switches in place and keeps the conversation, and a call with only these two keeps the greeting, suggestions and context. A name the bot doesn't list keeps the current look, with a console warning. See [Embedding](embedding.md#following-your-sites-dark-mode).

An inline chat loads with the page without taking focus or scrolling to itself.

In a React app, Next.js included, add the script after hydration, for example from a `useEffect` in a small client component. The loader adds the chat inside your element, and React must not find it there while it hydrates. The demo site's [`chat-script.tsx`](../site/app/%28site%29/chat-script.tsx) does this. The chat loads once per page load and lives as long as its element: put the element in a layout that stays, or link to the page with full page loads, because a client-side navigation away and back leaves the element empty.

## Inside a page (React)

With `@boldare/askdare/react` the chat is part of your page instead of an iframe ([React](react.md)). The tokens, parts and states above are the same. What differs:

- **The theme root is an element.** Where this page says `<html>` or `:root`, a chat inside a page has `<div data-askdare-root data-ask-bot="<bot id>">` with the same variant attributes. `:root` in a bot's `widget.css` means that element there, and the rest of `widget.css` applies only inside that bot's chat.
- **A bot with several looks** ([Themes](themes.md#several-looks-for-one-bot)) keys each look's tokens and `widget.css` by `data-ask-theme="<name>"` on the theme root, its own look as `default`, so a page that switched looks doesn't keep the old look's rules. `Theme` sets it to the look on screen, after that look's stylesheet has loaded ([React](react.md#switching-looks)); select a look with it in your own CSS, for example `[data-ask-theme="partner"] [data-ask-part="bubble"]`. A bot with one look has no `data-ask-theme`.
- **Your site's stylesheet can style the chat directly.** `[data-ask-part="…"]` selectors work from your own CSS, and unlayered rules win over the chat's `@layer askdare`. The chat's own styles never reach outside it.
- **A CSS reset must be in a layer before `askdare`,** or it overrides the chat. [React](react.md#with-a-css-reset-tailwind) has the lines for Tailwind CSS 3 and 4.
- **Your page's Content Security Policy applies,** not the iframe's: fonts and images in `widget.css` follow your policy.

## Accessibility

Accessibility is not configurable away. The focus ring is always visible, motion follows `prefers-reduced-motion`, the chat is a labelled dialog, and Escape closes it (or cancels a dictation). Every preset passes axe in every state, and its colors pass WCAG AA (AAA for text in Care); a customized theme with weak contrast triggers a warning in development.
