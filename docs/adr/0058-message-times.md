# ADR-0058: Times on messages

- **Status:** Accepted on 2026-12-30 by the maintainer, who added the same day that a site configures and styles times (decisions 3 and 4). Not built.
- **Date:** 2026-12-30
- **Amends:** [ADR-0024](0024-conversation-store.md) (what a history page carries) and [ADR-0055](0055-live-chat-from-the-console.md) (decision 3: what the Live view shows).
- **Related:** [ADR-0006](0006-support-matrix-and-versioning.md) (protocol), [ADR-0014](0014-runtime-language.md) (languages), [ADR-0049](0049-size-budgets.md).
- **Evidence:** the code of `release/0.10` at `9fb7455e`. The conversation store already gives every item the time it was written (`PositionedItem.at`), except OpenAI's, which gives `0`. No history message carries it.

## Context

Neither the visitor nor the person who answers sees when a message was written. Only the lines of a live chat ("Tom joined the chat") have a time. A colleague who opens a chat can't tell whether the visitor wrote a minute or a day ago. A time on every bubble would crowd a narrow chat.

## Decision

### 1. History messages carry an optional time

`HistoryMessage` gains `at`, in epoch milliseconds, absent when the store doesn't know. That covers `/history`, `/live` and the console's threads. An older client ignores it.

A message sent or received while the page is open takes the page's own clock until it is read from history. On OpenAI's store a reloaded message has no time and none is made up.

### 2. How times look by default

- **A separator per day:** "Today", "Yesterday", then the date, in the reader's language and time zone. A conversation that is all from today has none.
- **One time per group:** under the last of the messages one author wrote within five minutes, small and muted. The lines of a live chat keep theirs.
- **The full date and time** on hover, focus or a tap on that time, and always in its `<time>` for screen readers.
- **Nothing is announced:** a time is not part of what the live region reads out.

### 3. The site decides whether, where and how

`widget.times` is a value, or an object with any of the options below:

```ts
widget: {
  times: { show: 'all', messages: 'each', clock: '24h' }, // or 'live', true, false
}
```

| Option | Default | Other values | What it decides |
| --- | --- | --- | --- |
| `show` | `'live'` | `'all'`, `false` | Where: on the messages of a live chat from the request on, on every message, or only on live chat's own lines, as today. `true` is `'all'` |
| `messages` | `'group'` | `'each'`, `'hover'`, `false` | One time under a group, one under every message, only when a message is pointed at, focused or tapped, or none |
| `days` | `true` | `false` | The separators between days |
| `groupMinutes` | `5` | 1 to 60 | How far apart two messages of one group may be |
| `clock` | `'auto'` | `'12h'`, `'24h'` | The clock. `'auto'` follows the reader's language |

- **The default is `'live'`** because a person takes minutes to answer, where a bot takes seconds.
- **The console** takes the same object as `admin.console.times`, with `show: 'all'` as its default. The person who answers needs times more than the visitor does, but a team may turn them off or change their form too.
- **With `messages: 'hover'`** the time keeps its place in the layout, so nothing moves, and it stays readable for screen readers.

### 4. Styling

- **Three parts with public names,** as every part of the chat has: `message-time`, `day` (the separator) and `day-label`. `widget.css` and a page's own style sheet can change their color, size, position or line, or hide them.
- **Colors and sizes come from the theme** (ADR-0008), so each built-in theme and both color schemes have readable times with nothing to set.
- **The headless components** get the time as data, with `Chat.MessageTime` and `Chat.Day`. Each takes a function for its content, so a site can write "5 minutes ago" or its own format.
- **The docs show recipes:** times inside the bubble, times beside the message, and only separators.

## Build tasks

| Task | Waits for | Owns |
| --- | --- | --- |
| **r4** the time in the protocol and the console, with `admin.console.times` | j4 | `protocol/history.ts`, `conversations/history.ts`, `server/admin-console.ts`, `admin-console/live-thread.tsx`, `admin-console/thread.tsx` |
| **r5** times in the visitor's chat | r4, and ADR-0057's r1 (`bot/define-bot.ts`) | `react/` with its themes, `chat/`, `bot/define-bot.ts` (`widget.times`), `docs/styling.md`, `docs/themes.md`, the state gallery, `BUDGETS.md` |

"Today" and "Yesterday" come from the browser's `Intl.RelativeTimeFormat`, so they need no new text.

## Consequences

- The person who answers sees at a glance how old a message is.
- The React entry and the chat app grow. If r5 adds more than 1 KiB to an entry, it stops and asks the maintainer (ADR-0049).
- On OpenAI's store, times disappear on a reload. The docs say so.

## Alternatives considered

- **A time under every message as the default.** It crowds a narrow chat, and most messages of a group share one minute.
- **Relative times** ("5 minutes ago") as a built-in form. They need a timer, change while being read, and say too little a week later. A site can still write them with `Chat.MessageTime`.
- **A free format string.** It ignores the reader's language, and the function of `Chat.MessageTime` covers what `clock` doesn't.
- **Off by default for visitors.** Then most live chats would leave a visitor guessing how long they have waited.
