# ADR-0058: Times on messages

- **Status:** Accepted on 2026-12-30 by the maintainer, who added the same day that a site configures and styles times (decisions 3 and 4). Task r4 built decision 1, decision 2 in the console and `admin.console.times`, as "As built in 0.10-r4" records. Task r5 built the rest in the visitor's chat, as "As built in 0.10-r5" records.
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

## As built in 0.10-r4

Decision 1, decision 2 in the console's Live view and review, and `admin.console.times` (decision 3's console part). Where the code settles what the decisions left open:
- **Where a time comes from.** Each visible message takes the time of the stored item whose ID it carries: its own message, the call of an answer that is only an approval card, or the handoff note of a missed chat's offer entry. A person's message in `POST /live` takes its stored item's time, as in the history.
- **Only a positive safe integer that a `Date` holds** (at most 8.64e15) is sent as `at`. A store's 0, fraction, negative number, `NaN` or later instant leaves it out, so a custom store can't make a client refuse the page.
- **The console never makes up a time.** A message without `at` shows none, also one that arrives while a view is open, as on OpenAI's store.
- **The clock.** In the console, `clock: 'auto'` is English's 12-hour clock, since the console is in English. `clock` also sets the time of the chat's lines.
- **A group** is one author's messages on one calendar day, each at most `groupMinutes` after the group's first. Each person is an author of their own, by name. A message with notices ends its group, since its lines stand between it and the next message, and so does a message without a time.
- **`show`** picks the messages that get both times and day separators. With `'live'`, a message is in the live chat when a person wrote it, when the visitor wrote it to a person, or while the latest notice before it is `waiting` or `live`. The message whose notices open the chat isn't in it, so it shows no time, but it gets its day's separator: the times of its lines stand under their day.
- **A review built from transcript records** gives a turn's visitor message and answer the record's time, and each live entry the time of its history message.
- **The day label** sits at the top of a message's list item, not in an item of its own, so the thread's items stay its messages.
- **The full date and time** sit inside the same `<time>` as screen-reader text, and show as a tooltip on hover, on focus or on a tap, so the time takes the focus. Escape hides it (`data-dismissed`) until the pointer and the focus leave the time, since it covers what is above it (WCAG 1.4.13). No time is part of a live region.
- **The module** is `packages/askdare/src/times/`: the option's check (`options.ts`), the groups and separators (`place.ts`), the labels and times (`format.ts`) and calendar days (`calendar-day.ts`). It uses only `Intl` and `Date`, for r5 to reuse. The Live chunk gets the formatting through `ui.tsx`, so the page and its chunks keep one shared chunk.
- **Budgets** stay as they were: the admin console is 31,476 B of 31,744 B, and its Live chunk 5,521 B of 7,168 B.

## As built in 0.10-r5

Decisions 3 and 4, and the chat's part of decisions 1 and 2, in the widget, inside a page, on a bot's embed page and with the headless parts. Where the code settles what the decisions left open:
- **`widget.times`** is checked by `defineBot` with the console's rules (`checkTimes` in `options.ts`). A bad value stops it with the bot's ID and the option's path, such as `widget.times.groupMinutes`, in the format of the bot's other problems.
- **`ChatWidget.times`** is resolved on the server, with every option set, and travels in the public configuration. It is optional: a config without it, built by hand or cached by an older version, means the defaults (`CHAT_TIMES`). Browser code reads that constant, never the check.
- **The page's clock.** The visitor's message takes it when sent, an answer at `message.start`, and a person's message from `POST /live` when it arrives without the store's time. Every history read (a load, an older page, the recovery of a lost answer, the offer after a missed chat) brings the store's time or none. So a reload replaces the page's times, and on OpenAI's store leaves none.
- **`clock`** also sets the time of a live chat's lines, whatever `show` is. With `'auto'` their text is what it was.
- **The placement** runs in `MessageList` over the messages it shows, at the reader's clock and in their time zone. It runs again only when what it reads changes (a message's time, author or notices, the option or the calendar day), and a message whose place stays keeps the same value, so a streaming answer renders no earlier message again. There is no timer. `src/times/` stays out of `Root`, `useChat` and the store.
- **The parts.** `MessageTime` is a `<time>` that holds the short time, hidden from screen readers, and the full date and time, hidden from the eye by an inline style, so markup without a stylesheet never shows it. A function child replaces only the short time, and the full date stays. `Day` is a `p` around its `day-label`. Neither is ever inside the bubble, whose text the announcement reads.
- **The tooltip** of the default look is generated content: an `::after` with `content: attr(data-full) / ""`, from the time's `data-full`, on hover and focus. Escape hides it as in the console, before it closes the chat. Its alternative text is empty, so a screen reader reads the full date once, from the time's own text. A browser without that syntax drops the rule and shows no tooltip, and still reads the date.
- **The default look's places.** `Day` comes before the message and runs across the conversation, as a notice does. `MessageTime` goes in the message's body after the sources and before the forms: under what the message says, on its side. Times are muted text at full opacity, with tabular figures and a minimum width wider than "12:59 PM". With `messages: 'hover'` a time is hidden by its opacity only, so it keeps its place.
- **A known limit.** The chat knows a visitor's message is in a live chat from the notices before it. When those notices are on an older page not loaded yet, the message gets its time once that page loads. A person's messages always have theirs.
- **Budgets.** The React entry grows by 1,395 B, from 41,823 to 43,218 B, inside its budget of 44,032. The maintainer said yes to that on 2026-12-31 (ADR-0049 decision 3). The chat app's budget goes from 54,272 to 57,344 B (54,833 B now). The headless and embed cases grow by 21 B and 26 B.
