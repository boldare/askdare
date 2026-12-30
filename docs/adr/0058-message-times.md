# ADR-0058: Times on messages

- **Status:** Accepted on 2026-12-30 by the maintainer, as proposed. Not built.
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

### 2. How times are shown

- **A separator per day:** "Today", "Yesterday", then the date, in the reader's language and time zone. A conversation that is all from today has none.
- **One time per group:** under the last of the messages one author wrote within five minutes, small and muted. The lines of a live chat keep theirs.
- **The full date and time** on hover, focus or a tap on that time, and always in its `<time>` for screen readers.
- **Nothing is announced:** a time is not part of what the live region reads out.

### 3. Where they are shown

- **The console:** always, in the Live view and in the Conversations review.
- **The visitor's chat:** `widget.times`, per bot:

| Value | Shows times |
| --- | --- |
| **`'live'`** (default) | On the messages of a live chat, from the request on |
| `true` | On every message |
| `false` | Only on live chat's lines, as today |

The default is `'live'` because a person takes minutes to answer, where a bot takes seconds. The headless components get the time as data, and a component to show it.

## Build tasks

| Task | Waits for | Owns |
| --- | --- | --- |
| **r4** the time in the protocol and the console | j4 | `protocol/history.ts`, `conversations/history.ts`, `server/admin-console.ts`, `admin-console/live-thread.tsx`, `admin-console/thread.tsx` |
| **r5** times in the visitor's chat | r4, and ADR-0057's r1 (`bot/define-bot.ts`) | `react/`, `chat/`, `bot/define-bot.ts` (`widget.times`), `i18n/`, `BUDGETS.md` |

"Today" and "Yesterday" come from the browser's `Intl.RelativeTimeFormat`, so they need no new text.

## Consequences

- The person who answers sees at a glance how old a message is.
- The React entry and the chat app grow. If r5 adds more than 1 KiB to an entry, it stops and asks the maintainer (ADR-0049).
- On OpenAI's store, times disappear on a reload. The docs say so.

## Alternatives considered

- **A time in every bubble.** It crowds a narrow chat, and most messages of a group share one minute.
- **Relative times only** ("5 minutes ago"). They need a timer, change while being read, and say too little in a review a week later.
- **Off by default for visitors.** Then most live chats would leave a visitor guessing how long they have waited.
