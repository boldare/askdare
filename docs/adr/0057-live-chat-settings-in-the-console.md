# ADR-0057: Where a bot's live chats are answered, and its settings in the console

- **Status:** Accepted on 2026-12-30 by the maintainer, as proposed. Not built.
- **Date:** 2026-12-30
- **Amends:** [ADR-0055](0055-live-chat-from-the-console.md) (decision 1: with a channel and the console, a chat always goes to both) and [ADR-0032](0032-admin-store.md) (the admin store also keeps a few settings).
- **Related:** [ADR-0034](0034-console-roles.md) (roles), [ADR-0040](0040-studio.md) (bots managed in a database), [ADR-0054](0054-slack-thread-per-conversation.md), [ADR-0056](0056-when-nobody-is-available.md).
- **Evidence:** the code of `release/0.10` at `9fb7455e`. Nothing was prototyped.

## Context

Live chat works through a `liveChannel` such as Slack, through `admin.console.live`, or through both. Which one follows from what the app sets up, for every bot at once. Two things are missing:

- **A choice per bot.** With both set up, every request opens a Slack thread and an entry in the console, and the console's replies are posted to the thread. A team can't keep sales in Slack and support in the console, or keep one bot's visitors out of Slack.
- **A change without a deploy.** The people who answer decide how long a visitor should wait or whether live chat is on this week. Today each change is a commit and a deploy.

The studio (ADR-0040) will manage whole bots in a database. It is a package of its own and isn't built, and a team that wants five live chat settings shouldn't have to adopt it.

## Decision

### 1. `handoff.live.answerIn`, per bot

| Value | A request opens | Who can answer |
| --- | --- | --- |
| **`'both'`** (default) | Wherever the app has set something up, as today | Either |
| `'channel'` | A thread in the `liveChannel` only | The channel, such as Slack |
| `'console'` | A chat in the console only | The console |

- **`'both'` changes nothing** for an app that exists today, also with only one of the two set up.
- **`'console'` sends nothing to the channel:** no request, no visitor's message, no reply. The team hears of a chat through `notify`, or `onHandoff` without it, as an app without a channel does, and `offer` takes that app's default too.
- **`'channel'` keeps the chat off the console's list,** and the console's live actions refuse it. Its conversation stays in the Conversations review.
- **There is no "both, but without sync".** Slack's team would answer a visitor whom the console has already answered.
- **Checked at startup:** a value that names a place the app hasn't set up stops the route, with both options in the message. So does `'console'` on a bot with ADR-0054's `mirror`.
- **An open chat stays where it began.** The value counts when a request is made.

### 2. Settings in the console, off by default

```ts
admin: {
  store: postgresAdminStore({ … }),
  console: {
    allow: { anna: 'owner', tom: 'reviewer' },
    live: { settings: true }, // or { role: 'developer', fields: ['enabled', 'waitMinutes'] }
  },
}
```

The Live view then has **Settings**, for each bot in the user's scope:

| Field | What it changes | Bounds |
| --- | --- | --- |
| `enabled` | Live chat on or off for this bot. Off, a request is treated as one made while nobody is available (ADR-0056) | |
| `answerIn` | Decision 1 | Only places the code has set up |
| `waitMinutes`, `idleMinutes` | The two timeouts | As in code: 1 to 120, 1 to 240 |
| `names` | Whether visitors see colleagues' names | |
| `message` | The words while nobody is available, per language | Plain text, at most 500 characters, as in ADR-0056 |

| Option of `settings` | Default | What it decides |
| --- | --- | --- |
| `role` | `'owner'` | The least role that may change them. Others who may answer see them read-only |
| `fields` | all of the table | Which fields can be changed. The rest show their value, marked "set in code" |

- **Code gives the default, the console an override.** Each field shows the code's value and has "Use the code's value". A field nobody changed follows the code after the next deploy.
- **Saved at once, with no drafts.** The view shows who changed a field last and when. Someone who saves over a change they haven't seen is told so and sees it first.
- **In effect within 30 seconds** on every instance, as in ADR-0040, for new requests. A chat that is open keeps its place; its timeouts follow the new values.
- **What stays in code:** links, forms, tokens, channels, limits, `wholeConversation`, `join`, roles and `notify`. They reach other systems, cost money or widen who reads a conversation.

### 3. Where they are kept

`AdminStore` gains one optional member, `liveSettings`, with `get(bots)` and `put(bot, value, expectedVersion)`, on memory, Postgres and Upstash. `settings` with a store that lacks it stops the route, as a missing `liveChats` does.

- **Every read is validated** by the same checks as the code's options. A stored value that no longer passes, such as `'channel'` after Slack was removed, is ignored for the code's, `onError` hears its name, and the view says so.
- **When the store can't be read,** the last values read stay. With none, the code's apply. A chat never fails because of it.
- **The studio replaces it for its own bots.** A studio bot's settings live in its revisions, and this view then links to them instead of offering a second place.

### 4. Security and privacy

- **A stolen owner session** can turn live chat off, move it between places the code allows, show colleagues' names or change one text. It can't add a link, a recipient or a cost. Every change goes to `onAction` with the user, the bot and the fields' names.
- **`message` is plain text** in the visitor's chat, never Markdown.
- The settings hold no visitor's data. Who changed them is kept as `liveChats` keeps who answers.
- The tasks add these to `THREAT_MODEL.md`, and `/security-review` runs on r1 and r2.

## Build tasks

| Task | Waits for | Owns |
| --- | --- | --- |
| **r1** `answerIn` | j4 | `bot/define-bot.ts`, `server/handoff.ts`, `server/console-live.ts`, `server/live.ts` |
| **r2** settings: the stores, the server and the console's API | r1 | `admin/`, the store contract, the admin parts of the Postgres and Upstash packages, `server/admin-console.ts`, `server/console-live.ts` |
| **r3** settings: the view | r2 | `admin-console/`, `BUDGETS.md`, `e2e/` |

The guides are j7's, which waits for them.

## Consequences

- A team can start with one place and move bot by bot, and the people who answer can pause live chat themselves.
- A bot's behavior no longer follows from its code alone. The view and `doctor` show which fields are overridden.
- One more read per request for apps with `settings`, at most every 30 seconds per instance. Apps without it pay nothing.

## Alternatives considered

- **Wait for the studio.** It covers this for studio bots, but asks a team to move its bots into a database for five fields.
- **Every live chat option in the console.** Links and `join` change what visitors are shown or who reads along, so they stay with whoever reviews the code.
- **A setting for the whole app instead of per bot.** Bots are answered by different teams, and the console's roles are already per bot.
- **Drafts and rollback.** Worth it for instructions (ADR-0040). Five fields with "Use the code's value" don't need them.
