# ADR-0055: Live chat answered from the admin console

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see "Settled with the maintainer"). Decision 2's list is built by task 0.10-j1, the server's part of decisions 1, 2, 5 and 6 with the option table by task 0.10-j2, the console's API (decisions 3 and 4 on the server, and decision 7's `live` action) by task 0.10-j3, the Live view (decisions 3 to 7 in the console) by task 0.10-j4, Slack's `post` (decision 1) by task 0.10-j5, and joining without a request (decision 8) by task 0.10-j6, with the details below ("As built in 0.10-j1", "As built in 0.10-j2", "As built in 0.10-j3", "As built in 0.10-j4", "As built in 0.10-j5" and "As built in 0.10-j6").
- **Date:** 2026-12-25
- **Amended by:** [ADR-0057](0057-live-chat-settings-in-the-console.md) (2026-12-30): where each bot's live chats are answered (decision 1).
- **Amends:** [ADR-0044](0044-live-chat.md) (decision 5: a second place where people answer; decision 11: the console only reviews), [ADR-0034](0034-console-roles.md) (decision 1: a reviewer writes nothing; decision 2: the action table; decision 6: no trace of who is signed in), [ADR-0032](0032-admin-store.md) (decision 6: counts only; decision 7: the console's contents; decision 8: a session ends after 15 minutes) and [ADR-0054](0054-slack-thread-per-conversation.md) (two settings move, decision 8 below).
- **Related:** [ADR-0004](0004-threat-model.md), [ADR-0022](0022-guardrails-implementation.md), [ADR-0030](0030-handoff.md), [ADR-0031](0031-forms-and-leads.md), [ADR-0046](0046-studio-clients.md), [ADR-0049](0049-size-budgets.md), [ADR-0050](0050-consent-settings.md).
- **Evidence:** an audit of the code of `release/0.10` at `3ece3f92` (stores, console, live chat) and of the decisions above. Then two independent reviews of the draft, whose findings are worked in. Nothing was prototyped; numbers marked "estimate" aren't measured.

## Context

A visitor can talk to a person today only if the team uses Slack (ADR-0044), or if the app writes its own `LiveChannel`. The admin console already shows every conversation, has a sign-in, roles and a scope per bot, and runs in the app itself. A team without Slack, or one that doesn't want visitors' words in another company's tool, should be able to answer there.

**What can be reused as it is:** the four states and their timeouts, the notes in the conversation, `POST /live` and its polling, the lines, names and badge in the visitor's chat, the input checks, limits and token reservation of live messages. For the visitor nothing changes.

**What is missing** (from the audit):

| Gap | Today |
| --- | --- |
| A list of waiting chats | A chat's state is only in its conversation's notes. No store can list conversations by it |
| A way for a person to write | Replies come only from a vendor's signed request to the inbound route |
| A whole thread | A review built from transcript records leaves out what the visitor wrote to the person |
| Staying signed in | The session ends after 15 minutes, and takes a half-written reply with it |
| Noticing a new chat | The console never polls, and nothing tells the team |
| Knowing whether anyone is there | A visitor would wait ten minutes for nobody |
| Who may answer | A `reviewer` writes nothing, and a `developer` may also spend tokens |
| Who answered | The session knows a user's ID, not their name, and no action is recorded |

## Decision

### The setting: options, with one default each

```ts
export const { GET, POST, DELETE } = createChatHandler({
  bots, // with handoff: { live: true }
  onHandoff: emailHandoff({ … }), // tells the team that someone is waiting
  admin: {
    store: upstashAdminStore(),
    console: {
      allow: { anna: 'reviewer', tom: { role: 'reviewer', bots: ['support'] } },
      live: true, // or an object with any of the options below
    },
  },
});
```

`live: true` is enough to start. Which bots have live chat, how long a visitor waits and whether names show stay in the bot's `handoff.live`, whichever place answers.

| Option of `admin.console.live` | Default | Other values | What it decides |
| --- | --- | --- | --- |
| `role` | `'reviewer'` | `'developer'`, `'owner'` | The least role that may answer (4) |
| `notify` | the app's `onHandoff`; with a `liveChannel`, nothing more | a function like `emailHandoff()`, or `false` | Who hears that someone is waiting (5) |
| `url` | none | the page where the team opens the console | The link in that message (5) |
| `offer` | `'always'` with a `liveChannel` or a notice, else `'open'` | either one | Whether a person is offered only while someone has the console open (6) |
| `checkSeconds` | `5` | 3 to 15 | How often an open console looks for chats and messages (7) |
| `sessionHours` | `8` | 1 to 24, or `false` | How long a user who may answer stays signed in while the console is open (4) |
| `onAction` | none | a function | Hears who joined, replied, ended or marked a chat, without its content (4) |

**Fixed for security or privacy:**

| What | Why |
| --- | --- |
| Off by default | It lets console users write to visitors |
| The role and the bot scope are checked on every request | A person sees and answers only their bots' chats |
| The list holds no text and no visitor's name | It is a second place to erase |
| The visitor sees a name only with the bot's `handoff.live.names` | One setting decides it, whichever place answers. Colleagues see each other's names in the console |
| Browser notifications and the notice to the team never quote the visitor, beyond what `content` allows | They land on lock screens and in mailboxes |
| Upper bounds on text, replies and open chats | A stolen session or a flood stays small |

**Checked at startup,** with an error that names the options: a store without the list (2); a bot with `handoff.form` and nobody to receive its values (3). A console with `live` and no bot that has `handoff.live`, or no user who may answer, is a warning, there and in `doctor`.

### 1. The console is a second door to the same chat, not a second channel

The conversation is where a live chat happens; Slack and the console are two ways into it. So the console doesn't implement `LiveChannel`, whose `receive` exists for a vendor's signed requests. Core gets two internal functions beside `inbound`, `reply` and `end`, which run the same steps: the event claimed once, the state read with its timeouts, the append against the version read, the retry on a conflict, the tokens counted.

| The app has | A request opens | Who can answer |
| --- | --- | --- |
| `liveChannel` only | A Slack thread, as today | Slack |
| **`console.live` only** | A chat with a target of its own, `console:<random>` | The console |
| Both | A Slack thread, and an entry in the console | Either, also in turns |

- **With both,** the chat keeps Slack's target, so everything from Slack works as today. A reply from the console is stored first and then posted to the thread through one new optional method of the port, `post?(target, { text, name, at }, signal)`, so the team in Slack sees it. A channel without it still works, and `doctor` warns that Slack won't show the console's replies.
- **A bot with `handoff.live`** now needs a `liveChannel` or `console.live`; today's startup error names both.
- **For a `console:` target** `send` and `close` have nobody to call. The name `console` is refused for a channel, and no sealed reference is ever made for such a chat, so no inbound request can reach it.
- **If Slack can't open a thread,** the chat opens for the console alone when someone has it open; otherwise it fails as today.
- **In a conversation with a mirrored thread** (ADR-0054), every chat keeps that thread's target, however it began and even if Slack didn't take the post. With another target, a colleague's reply in the thread would be told that the chat is over.
- **A reply is a request someone waits for,** not work after a response. It carries a random ID made by the page, claimed like a vendor's event, so sending it again after a lost connection stores it once. It has 10 seconds and answers `stored`, `ended`, `deleted` or `busy`; in every case but the first, the text stays in the field.
- **On OpenAI's store,** which keeps no versions, the race ADR-0044 accepts for Slack stays here too: a reply at the very moment a chat ends can land after the end. The view shows it where it landed.

**Why not a `consoleLiveChannel()`:** the port allows one channel per handler, so a team would have to choose between Slack and the console. Many will want Slack to tell them and the console to answer in.

### 2. The list of chats lives in the admin store

`AdminStore` gains one optional member. `console.live` needs a store that has it, and the route refuses to load otherwise, as `transcripts` does without a store.

```ts
export interface AdminLiveChat {
  readonly bot: string;
  readonly conversationId: string; // sealed before it reaches a browser, as everywhere
  readonly target: string;
  readonly state: 'waiting' | 'live' | 'missed';
  readonly openedAt: number;
  readonly activityAt: number;
  /** Who answers it: a name for the team's own list, never shown to the visitor from here. */
  readonly by?: string | undefined;
}

export interface AdminLiveChats {
  put(chat: AdminLiveChat, options?: AdminWriteOptions): Promise<void>;
  /** Also refuses a late `put` of the same chat for an hour. */
  remove(conversationId: string, target: string, signal?: AbortSignal): Promise<void>;
  /** Open chats first, the longest waiting at the top; then missed ones. At most 100. */
  list(query: { readonly bots?: readonly string[]; readonly limit: number }, signal?: AbortSignal): Promise<readonly AdminLiveChat[]>;
  /** Someone with a console open takes chats for these bots, or all, until `until` (decision 6). */
  attend(who: string, bots: readonly string[] | undefined, until: number, signal?: AbortSignal): Promise<void>;
  /** Asked before a chat opens: whether someone is there, and how many chats are open. */
  desk(bot: string, signal?: AbortSignal): Promise<{ readonly attended: boolean; readonly open: number }>;
}

export interface AdminStore {
  // …
  readonly liveChats?: AdminLiveChats | undefined;
}
```

- **It is an index; the conversation's notes stay the truth.** Core writes the entry after the note. Opening a chat, and every action on it, reads the note first and corrects the entry.
- **A stale entry repairs itself.** Each poll checks up to five entries that are past their timeout, which also writes the overdue `missed` or `ended` note. If the entry was never written (a crash after the note), the visitor's next `POST /live` writes it; each instance checks this once per chat, so reads stay as cheap as today.
- **Deleting is final.** `deleteConversation` removes the entry with the other records, and `sweep()` what is past `retentionDays`. A removed chat leaves a mark for an hour, a hash and no ID, so a write that arrives late can't bring it back.
- **`by` is a colleague's name,** kept for the team whatever the bot's `names` says, and gone with the entry.
- **Missed chats stay on the list** until someone marks them done, or the retention ends, so that a request made at night isn't lost from sight. A person can read the conversation there. They can't write in it any more: the visitor's page has stopped looking (decision 8 changes that).
- **Bounds, per bot:** 200 open chats, checked before one opens; past that, a request answers as when nobody is available, and `onError` hears it. Of the missed ones the newest 200 are kept, so an unattended list never blocks a new chat.

| Store | How | One poll of the list |
| --- | --- | --- |
| Memory | A map; one instance only, so `doctor` fails it outside development | Nothing |
| Postgres | A table in the next admin migration, run before the deploy like the others | 1 query |
| Upstash | One hash, with `attend` and the marks beside it, no migration | About 2 billed commands |

**Why not the conversation store:** OpenAI's, the default, can't list anything. **Why not the rate-limit store:** it only counts. **Why not a port of its own:** a second interface, contract suite, migration and `doctor` check, for apps that need the admin store for the console's conversations anyway. The price is that turning live chat on also turns the admin store's records on; the docs say so.

### 3. What a person sees and does in the console

A **Live** view, for users who may answer, in a chunk of its own loaded on use:
- **The list:** waiting, live and missed chats of the bots in scope, with the bot, how long the visitor waits and who answers.
- **The chat:** the whole conversation from its first message, read from the conversation store page by page, with the bot's reason and summary when the model asked for a person. It is never built from transcript records. The same fix gives the Conversations review the visitor's live messages it lacks today.
- **Replying joins the chat,** as in Slack: the first message moves it to `live`. The text is Markdown through the chat's own sanitizer, at most 4,000 characters. Enter sends, Shift+Enter breaks the line.
- **Two people:** the list and the chat show who answers. A second person is asked to confirm before their first message, and isn't blocked: a colleague who left must not hold a visitor.
- **End chat** brings the bot back. **Done** takes a missed chat off the list.
- **If the visitor deletes the conversation,** the view says so and drops it.
- **Accessibility:** new messages go to a polite live region, and never move the focus. A draft survives a new message, opening another chat and the renewal of the session. In the last minutes before `sessionHours` end the view warns, since signing in through the app loads the page anew and loses the draft.
- The console stays in English, as it is.

**What the chat can't show:** contact details from the handoff form. askdare stores no form values (ADR-0031); they go to `onHandoff` or `onLead`. So a bot with `handoff.form` and only the console needs a notice, `onHandoff` or `notify`. `onLead` isn't enough, since it hears nothing when a chat opens. Without a notice the route refuses to load: a visitor's address would be lost.

### 4. Who may answer, and for how long

- **`role: 'reviewer'` by default.** A reviewer already reads the conversations, and answering spends no tokens. ADR-0034's rule becomes: a reviewer writes nothing, unless the app turns `console.live` on. The public demo doesn't, so it stays read-only. A team whose reviewers only audit sets `'developer'`.
- **The name** is the `name` of the identity token the app signs, kept in the sealed admin token. The visitor sees it only with the bot's `names`. Someone signed in with `ADMIN_SECRET` has no name, so the visitor sees the chat's own word for the team, in their language. There are no pictures in this version, so the chat shows initials.
- **The session is renewed while the console is open.** The page asks for a new token before the old one ends; the server checks the user, role, bots and secret again and keeps the session's ID and its sealed start. The references to conversations, which end with the token today, end with the session instead; every request still checks who asks. After `sessionHours` the user signs in anew. A removed user is still out at the next request, and a reload still signs in again. `false` keeps today's 15 minutes. Only users who may answer, in apps with `console.live`, get longer ones.
- **`onAction`** gets the action, the subject, the bot, the conversation's ID and the time, never the text. It is the first record of who wrote to a visitor; storing it is the app's choice.

### 5. Telling the team

- **`onHandoff` is called when a chat opens and there is no `liveChannel`,** with the same ten seconds as a one-way request. So `emailHandoff()`, `webhookHandoff()` and the HubSpot and Zendesk add-ons work as notices with no new code, and carry what the bot's `content` allows, contact details included. A bot with a Slack channel is told there already; `notify` with a function adds a second notice.
- **The report gains `live: { url? }`,** so that the built-in transports can say that the visitor is waiting now and where to answer. The link is the app's own `url`, usually the page that signs people in, never made from the request's `Host`.
- **A notice that fails** goes to `onError`. The chat opens all the same if someone has the console open. If nobody has, it would wait for no one, so the request ends as a failed one does today: `saved` through `onLead`, or `failed`.
- **A message left while nobody is available** goes where it goes today, to `onLead`, else `onHandoff`; with neither, to `notify`.
- **HubSpot and Zendesk open a ticket for every chat** this way, answered or not. The docs say so; a team that doesn't want it passes another function, or `false`.
- **`doctor`** runs the notice's own checks for these bots, and the playground previews it.
- **With the console open:** a number on the Live tab and in the page's title, and, after one click, a browser notification and a short tone. They need no change to the console's Content Security Policy. A background tab may be checked only about once a minute, because browsers slow its timers.
- **With the console closed,** only the notice reaches the team. Web push would need keys, a service worker and stored subscriptions, so it is out of scope.

### 6. Offered only when someone is there

- **`offer: 'open'`:** the chat offers a person only while someone who may answer that bot has the console open and "Taking chats" on. The console marks this once a minute, and it lapses after three, so a closed laptop stops counting. If a browser froze the tab for longer, the view says on return that it was away. Otherwise the visitor gets what they get today when nobody is available: the form, or the text.
- **`offer: 'always'`:** as with Slack today.
- **The default follows from the setup:** with no `liveChannel` and no notice, only an open console can answer, so a request made to a closed one would always be missed.
- **Asked again when the form is sent,** which can be hours after it was shown. If nobody is there by then, it is kept as a message, as today.
- **The bot's own `handoff.available` still applies;** both must agree. Office hours keep working, and so does l1's Slack availability.
- **What is stored** is a pseudonym, the bots and an end time, for three minutes at most.

### 7. Requests and cost

One console action, `live`, returns the list and, for an open chat, what is new since the last message. It runs every `checkSeconds` while there is an open chat, and every 15 seconds otherwise.

| One console open for 8 hours, 22 days a month (estimate) | At `5` | At `15` |
| --- | --- | --- |
| Polls | about 127,000 | about 42,000 |
| Upstash commands for the list | about 253,000, or 0.51 USD | about 85,000, or 0.17 USD |

Marking that someone is there adds a few percent. An open chat adds up to two reads of the conversation store per poll; on OpenAI Conversations they use no tokens but count toward the project's request limit. Replies are limited to 60 a minute per user; the console's reads have no limit, as today.

### 8. Joining a chat nobody asked for

Watching a conversation go wrong and stepping in is the next step, and ADR-0054 already solves its hard parts for Slack: an answer that is streaming finishes first, the visitor's page notices the person, and the visitor is told beforehand that people may read along.

- **One shared setting, `handoff.live.join`,** off by default: `true`, or `{ checkSeconds, notice }`. These two options move here from ADR-0054's `mirror`, with the same defaults (15 and `true`) and meaning, since they are about joining and not about Slack. `mirror` turns `join` on, and `mirror` with `join: false` is refused at startup; `join: { notice: false }` leaves the sentence out.
- **In the console,** a review of a conversation active in the last 10 minutes then has **Join chat**. It writes the same `live` note as a takeover in Slack, and puts the chat on the list. The target is the mirrored thread's when there is one, else `console:<random>`.
- **While an answer is streaming,** a reply answers `busy`. The view says that the message goes out right after the answer and sends it again with the same ID until it is stored, or shows that it failed.
- **A missed chat** can be joined the same way while the visitor is still active.
- **Consent** (ADR-0050): the built-in text names the team as a reader for a bot with `join`, not only with `mirror`.
- **It needs `handoff.live` on the bot.** A page built with the AI SDK or AG-UI add-on doesn't carry live chat, so such a bot should leave `join` off; the docs say so.
- **It is a task of its own,** and can land after the rest.

### 9. How it fits with everything else

| Feature | With live chat from the console |
| --- | --- |
| Button, the bot's own request, form, limits, texts, lines, badge | Unchanged |
| Input checks, prompt versions, `askdare eval` | Unchanged |
| Consent | Unchanged; with `join`, the built-in text names the team as a reader |
| Dashboard | A chat still counts once, as a delivered handoff. Joined chats aren't counted |
| `onTranscript`, `admin.transcripts` | Live messages stay out of both, as today |
| Slack availability (l1) | Unchanged; asked together with `offer` |
| The whole conversation (l2) | Not needed: the console reads it all. The setting needs `liveChannel` |
| A Slack thread per conversation (ADR-0054) | Works beside it; both use `join` |
| `askdare migrate` (ADR-0051) | An open chat goes on. Its list entry comes back with the visitor's next read |
| Clients of an agency (ADR-0046) | The scope per bot covers it |
| The kill switch | Closes the console too, so nobody can answer while it is on |
| Files | Stay in the message field during a live chat, as today |
| The public demo console | Unchanged: no `live`, no Live tab |

### 10. Security and privacy

The implementing tasks add these to `THREAT_MODEL.md`:
- **A console account that writes to visitors.** A stolen session can now speak for the team. The role, the scope, the 15-minute token with its checks at each renewal, the cap of `sessionHours`, the reply limit and `onAction` bound it. `sessionHours` is the trade: a shared computer left open can answer for longer.
- **The visitor's text in the console** is untrusted, and rendered as the review renders it today.
- **A person's text to the visitor** takes the path of T47. The bot's input checks don't run on it, as with Slack.
- **The list** adds two kinds of data: which conversation waits, and the name of the colleague who answers. Deleting the conversation removes both.
- `/security-review` runs on tasks j2 and j3.

## Build tasks

They join the 0.10 rollout. Paths are under `packages/askdare/src/` unless they start with another folder.

| Task | Waits for | Owns |
| --- | --- | --- |
| **j1** the list in the stores | nothing | `admin/port.ts`, `admin/memory.ts`, the store contract in `testing/`, the admin parts of `packages/askdare-postgres` and `packages/askdare-upstash` |
| **j2** the server: `reply`, `end`, the console target, `notify`, `offer`, the settings | j1, l2 | a new `server/console-live.ts`, `server/live.ts`, `server/handoff.ts`, `server/admin-records.ts`, `handoff/`, `limits/limits.ts`, `testing/memory-live-channel.ts`, `server/handler.ts` (with everything j3 needs wired), `next/create-chat-handler.ts` |
| **j3** the console's API: the `live` actions, roles, names, renewal, `onAction`, the review's missing messages | j2 | `server/admin-console.ts`, `server/admin-roles.ts`, `security/tokens.ts` |
| **j4** the Live view | j3 | `admin-console/`, `scripts/inline-assets.mjs`, `BUDGETS.md`, `site/e2e/` |
| **j5** Slack shows the console's replies | j2 | `packages/askdare-slack/` |
| **j6** joining without a request | j4, g4, g8 | `bot/define-bot.ts`, `server/live.ts`, `server/handler.ts`, `turn/item-turn.ts`, `conversations/history.ts`, `chat/`, `server/public-config.ts`, `i18n/`, `server/admin-console.ts`, `server/admin-roles.ts`, `admin-console/` |
| **j7** docs, threat model, review | j4, j5, d1 | `docs/`, `THREAT_MODEL.md`, `llms.txt`, `skills/askdare/SKILL.md`, `ROADMAP.md` |

- **`server/handler.ts`** goes g2, g7, l2, j2, g8, j6. So g8 also waits for j2. If g8 slips to a later release, j6 doesn't wait for it.
- **j6 builds what ADR-0054's m3 and m4 share with it,** and the saving of a store read per `POST /live` that ADR-0054 gave to m2. Those three shrink, and all of ADR-0054's tasks from m1 on come after j6. If time runs out, 0.10 ships j1 to j5 and j7, and j6 goes with ADR-0054's tasks.
- **j1 may meet the rollout's m1** in `packages/askdare-postgres`; whoever merges second rebases.
- **Changesets:** minor for every package a task touches.

**What each task must show:**
- **j1:** the contract on all three stores: order, scope, bounds, a late write that doesn't bring an ended chat back, deletion, `sweep`, an old store without the member.
- **j2:** each row of decision 1's table, both people at once, a reply sent twice, a reply at the moment the chat ends, Slack failing to open, the notice failing with and without someone there, each `offer`, a form sent after the console closed, each refusal and warning at startup. Without `console.live`, nothing changes, and no test of ADR-0044 is edited.
- **j3:** every action against every role and scope, a removed user at renewal, a reference used after a renewal, the end of `sessionHours`, no text in `onAction` or a log.
- **j4:** the whole path in a browser: a visitor asks, a person answers, the visitor reads it, the bot comes back. Also a draft across a renewal, and the view on a phone.
- **j5:** the fake Slack gets the reply once, escaped and quoted, and its own event doesn't come back as a message.
- **j6:** joining during an answer, joining with and without a mirrored thread, the page noticing it with each `checkSeconds`, the notice in seven languages.
- **j7:** one table of the options with defaults and ranges; how to sign the team in; what a chat costs on each store.

**Only the maintainer can do these:** approve the pull requests, run `/security-review`, and try the whole path on the site with a second person.

## Consequences

- **Live chat works with nothing but askdare,** and visitors' words needn't leave the app and its stores.
- **The console becomes a tool people keep open,** with longer sessions and constant polling, not only a page to look things up.
- **`admin.store` is required** for it, and starts recording turns and ratings.
- **The admin store keeps its first per-conversation state,** though never its text.
- **During a Slack outage** in a chat that lives in both places, the visitor's messages fail as today, even if someone answers from the console.
- **New public API** (recorded in ADR-0006 by the release's review): `admin.console.live` and its options, `AdminStore.liveChats` with `AdminLiveChat` and `AdminLiveChats`, `LiveChannel.post`, `ChatHandoffReport.live`, `name` read from the console's identity token, and `handoff.live.join` with j6.

## Alternatives considered

- **Waiting for 0.16,** as the roadmap had it. The server part of ADR-0044 is done, l2 and ADR-0054 are about to change the same files, and deciding `join` once is cheaper than moving it later.
- **An existing help desk** (Chatwoot and others) through a bridge. It stays in the roadmap for teams that have one; it doesn't help a team that has none.
- **A "support agent" role.** A fifth role breaks the order in which each role includes the one before: an agent isn't more or less than a developer. The `role` option gives the same with less.
- **A chat locked to one person.** Someone who closes their laptop would block the visitor until a timeout.
- **A held connection to the console** instead of polling. The reasons of ADR-0044 hold: without pub/sub the server would poll the store itself, in a function billed by time.

## Out of scope

Ready-made answers, internal notes and a status per conversation, transfers and queues, files, typing indicators, pictures, web push, a console in other languages, statistics per person, HubSpot or Zendesk two-way. Notes and statuses stay in 0.16.

## As built in 0.10-j1

Decision 2's list, in the three stores and `adminStoreContract`. Nothing uses it yet. Where it goes beyond the decision or departs from it:
- **The query of `list`** is `{ readonly bots?: readonly string[] | undefined; readonly limit: number }`, as every optional property of the port takes `| undefined`. `bots` absent lists every bot, and `[]` none.
- **One entry per conversation.** A write with the stored entry's target merges: the state only moves forward, from `waiting` to `live` to `missed`, the activity takes the later time, and `by` follows the write when it sets one and its activity is not older. The bot and `openedAt` keep their first values. A write with another target replaces the entry only when it opened later.
- **Marks.** `remove` marks the conversation and target for an hour, and `deleteConversation` marks the whole conversation, with or without an entry. So every delete of a conversation leaves a mark, in any app with an admin store. A mark holds a hash, never the ID or the target: SHA-256 in the memory store and Postgres, and SHA-1 in Upstash, as its other key names.
- **Attends.** `[]` counts for no bot, and an `until` that has passed ends the attend at once. Each `attend` and `sweep` deletes expired attends. In Postgres one `attend` deletes at most 100, and the rest go with later calls or the sweep.
- **Retention.** `sweep()` deletes entries whose activity is before `recordsBefore`, then expired marks and attends, before the records. All count toward its `limit`. In Upstash the marks expire on their own, and the sweep doesn't touch them. An entry with recent activity stays when its conversation's records go.
- **Postgres** has three tables in admin migration 5, not one: `askdare_admin_live_chats`, `askdare_admin_live_marks` and `askdare_admin_live_attends`. Deleting a conversation and `sweep()` need them, so both fail on a schema at version 4 until `migrate` runs. Records are still written there.
- **Upstash** keeps the list in the hash `<prefix>admin:live` and the attends in `<prefix>admin:live:attend`. Each mark is a key of its own that expires in an hour. A write whose activity is already past the retention writes nothing, as a record past it.

## As built in 0.10-j2

The server's part of decisions 1, 2, 5 and 6, with the option table. No user could answer with it alone: the console's API is task j3, and its Live view j4. Without `admin.console.live`, the handler behaves as before. Where the code departs from the decisions above, or settles what they left open:
- **A reply carries the chat's target,** as its list entry has it. Another chat's target answers `ended`, so a colleague who answers an old entry never writes into a newer chat of the same conversation.
- **Another bot's conversation answers `deleted`** to a reply and to an end, which leave the list alone. Every entry is written for its conversation's own bot, so the entry there is that bot's. A conversation the store no longer has gets its entry removed.
- **A duplicate in flight answers `busy`.** The page's ID is claimed for 10 minutes. The same ID again answers `stored` once a mark in the limits store says the first was stored, and `busy` before that. A reply that finds nothing to store releases its claim, so the page can send it again.
- **A reply's text is never cut.** Control characters are removed and the text trimmed, as a channel's text is, and then a text that is empty or longer than 4,000 UTF-16 code units is refused.
- **A reply and an end each race their 10 seconds.** A reply cut off after its append answers `busy`, and sending it again may store it twice.
- **On OpenAI's store, a reply that read the chat before the end landed is stored after it,** as decision 1 accepts. When it carries a state note, as the first reply to a `waiting` chat does, the chat is noted `live` again, and the bot stays silent until the chat ends, for example after `idleMinutes` without a message. The end's mark refuses its list entry for an hour, so the list may not show it.
- **`post` gets a name only with `handoff.live.names`,** as the visitor does.
- **`by` also comes from a channel's person:** the name of a channel's event writes it, whatever `names` says, as a colleague's name does.
- **The name `console` and `console:` targets are refused only with `console.live`.** Without it, a channel named `console` loads, and its `console:` targets are handled as before. With it, an `open()` that resolves to such a target counts as failed, and an inbound event about one is dropped before its ID is claimed.
- **Availability is asked again at form time only for console-served bots.** Without `console.live`, a sent handoff form opens the chat as before.
- **A `notify` function runs beside `open()`,** and the request waits for both, each within its 10 seconds. So it also hears of a chat that the channel then fails to open.
- **`report.live` is set only with `console.live`,** and only when the request is opening a live chat. The notice gets it before the chat opens, so the chat may still fail to open. Without the option, every report stays as it was, byte for byte.
- **`url` must be `https:`,** by a handoff link's rules (ADR-0056) without `mailto:` and `tel:`. Unknown keys are refused, so a typo can't leave an option at its default.
- **`onAction`'s fields:** `action` (`join`, `reply`, `end` or `done`), `subject` (the identity token's `sub`, absent for a sign-in with `ADMIN_SECRET`), `bot`, `conversationId` and `at`. `createChatHandler` wraps it, so a throw is logged by its class name only. j2 checks and resolves it, `checkSeconds` and `sessionHours`, and j3 uses them.
- **A failed `desk` read means nobody,** also for a bot with Slack: a read that throws or takes over two seconds, beside `handoff.available`. `onError` hears its class name. A desk that counts 200 open chats means nobody too, and `onError` hears the bot's ID.
- **The playground doesn't read `desk`.** It opens no chat, so it asks the bot's own `available` only, and previews a console-served bot's request with nobody at the console.
- **Ending from the console tells a channel `close(target, 'person')`,** as a person's end in Slack does. A console target tells nobody. A chat whose state is out of reach is ended with the entry's target, as a person's end event does.
- **The limit of 60 replies a minute lives in `reply`,** per pseudonym of a subject that j3 passes. A duplicate never counts.
- **The list's writes** go through the admin writer, within 10 seconds each: in the background on a visitor's request, and awaited by `reply`, the end and `overdue`. A failure reaches `onError` by its class name. `overdue` reads each chat as `status` does, and also corrects the entry's state and activity when they lag. The repair on `POST /live` writes once per chat per instance, kept in a set of at most 5,000.
- **A console-only bot's message form** is refused with neither `onLead`, `onHandoff` nor a notice. `onHandoff` counts, since a message left while nobody is available reaches it before the notice.
- **`wholeConversation` without a `liveChannel` is refused** at startup (decision 9).
- **ADR-0056's "or a live channel that knows who is there" isn't built.** `handoff.unavailable` still needs `handoff.available`, which is u1's rule in `defineBot`. Letting the console's desk stand in for it is a follow-up.

## As built in 0.10-j3

The console's API: decisions 3 and 4 on the server, and decision 7's `live` action. The Live view is task j4. Without `admin.console.live`, the console behaves as before. Where the code departs from the decisions above, or settles what they left open:
- **Seven actions,** each with `admin.console.live.role` as its least role: `live` (the poll), `live-page` (an older page of a chat), `live-reply`, `live-end`, `live-done`, `live-attend` and `renew`. ADR-0034's table stays as it is, and `actionRole` adds these. Each answers `404` before it reads its body to a session below the role, or one whose scope holds no bot with `handoff.live`. `renew` also answers `404` with `sessionHours: false`.
- **Every action on a chat reads the bot from the conversation store,** never from a list entry. A conversation of a bot outside the session's live bots answers `404`.
- **The sign-in answer gains `live`** for a user who may answer: `{ bots, checkSeconds, endsAt?, name? }`. `endsAt` is the session's end in Unix seconds, absent with `sessionHours: false`. Without `admin.console.live`, the answer is as it was.
- **Renewal skips the sign-in limits.** `renew` presents no credential to guess, and every request already checks the kill switch, the origin, the user in `allow` with the same role and bots, and the secrets. Counting it would let a few open consoles use up the app's 20 sign-ins an hour. A renewed token keeps the session's ID, start and name. It lasts 15 minutes at most, and never past `sessionHours` after the start, read from the current options. A request after that end answers `session_expired`, also with a token renewed under a higher `sessionHours`.
- **The session's start and name** are the admin token's `ast` and `anm` claims. A token without `ast`, from before 0.10, starts at its `iat`. A start after `iat` is refused, and so is a name that `personName` would change.
- **References last to the session's end only for sessions that may renew:** users who may answer, with `sessionHours` set. Every other session's references end with its token, as before. Lists, reviews, the playground and the dashboard's `seal` all follow this rule.
- **The name is read only with `admin.console.live`,** from the identity token's `name`, cleaned by `personName`. A sign-in with `ADMIN_SECRET` has none.
- **`join` comes from the entry read before the reply:** a stored reply to a chat whose entry was `waiting`. Two people who reply at once may both be reported as joining. A failed read only skips `join`.
- **`end` is reported whenever the end answers `ended`,** also for a chat that had just ended, which the end answers alike.
- **`done` acts only on a missed entry.** A waiting or live one answers `open` and stays, and a chat with no entry answers `gone`.
- **For a conversation the store no longer has,** a reply and an end answer `deleted`, and done answers `gone`, without calling j2's `reply` or `end`. Each removes the entry the session's list holds for that conversation and target. A missed entry would otherwise stay until the retention ends.
- **The open chat's state comes from its list entry,** as the poll corrected it: `ended` when the list doesn't hold it, and `deleted` when the store has no conversation. The list reads at most 100 entries, so a chat past them shows as `ended`.
- **The poll's open chat** answers the latest page with `reset` without an `after` on it, and otherwise the messages from `after` on, that message included, so a notice added to it reaches the page. One deadline of 10 seconds covers every read of a request, and `overdue` gets 5 of them. Writes get 10 seconds of their own.
- **The thread's cursor is the history cursor** of `POST /history`, bound to the bot and checked against the reference's conversation. Another conversation's cursor answers `invalid_input`.
- **The reason and summary come through an internal field of the history page,** `asked`, by the answer whose turn's handoff call ran. Another one, `toPerson`, marks the visitor's messages to a person. `POST /history` picks its fields one by one, so neither reaches a visitor. With `toPerson`, a review shows the visitor's live messages too: with transcript records, each turn's `people` becomes `live`, the team's messages and the visitor's to them in stored order.
- **An attend names the session's live bots** under a pseudonym of its session, so two tabs, or two people with `ADMIN_SECRET`, count apart. It lapses after three minutes, and `taking: false` ends it at once.
- **`onAction` hears a second `reply` when the page sends a stored reply again,** under the same ID, after a lost answer.
- **`onAction` is never awaited by the answer.** It runs in `waitUntil`, and a throw or a rejection reaches `onError` by its class name only, also with `createRequestHandler` used directly.

## As built in 0.10-j4

The console's Live view: decisions 3 to 7 in the page. Without `admin.console.live`, the console looks and works as before. Where the code settles what the decisions left open:
- **Live is the first view** for a user who may answer, and never shows otherwise. It doesn't wait for the bots' configuration.
- **The count is the waiting chats** on the last list: a badge on the Live tab, whose name says "N waiting", and `(N) askdare console` as the page's title. The title is `askdare console` again at 0 and once the poll stops.
- **The page's own script holds only the poll and the count.** The poll runs every 15 seconds, or every `checkSeconds` while a chat is open in the Live view, one request at a time, each ended after 20 seconds. A stored reply, an end or a done polls at once. It asks for the open chat only while the Live view shows, and no more once the chat ended or was deleted. The open chat keeps the last reference the list gave for its target, since the list reseals every reference.
- **The chunk loads at sign-in** for a user who may answer, since Live is the first view, and runs taking chats, renewal and alerts whatever view shows. Of the page's modules it imports only `api` and `ui`, and gets the poll and `Thread` through its props and `startLive`, so the page and its chunks keep one shared chunk. A sign-out stops them before the token goes. A session that ends on its own stops them without a request.
- **Taking chats starts off** in every tab. Turned on, it marks at once and then every minute. It sends `taking: false` when turned off, and on sign-out and on `pagehide` (with `keepalive`) while on. When more than three minutes passed between two answered marks, the view says how long the tab was away and marks again at once.
- **Alerts** start with one click on "Turn on alerts". From then on, each chat that waits now and wasn't on the previous list plays a tone of half a second from an `OscillatorNode`. While the tab is hidden it also shows a notification, "A visitor is waiting", with the bot's ID as its body and nothing else. Denied or missing notifications, and a constructor that throws as in Chrome on Android, leave the tone. The first list alerts nothing.
- **Renewal** runs 12 minutes after each token arrived, on the page's own timer, and never compares `expiresAt` with the page's clock. It tries again every 15 seconds on a network error or a 5xx while the token lasts, stops on `not_found`, and stops once a token lasts to `endsAt`. It needs `endsAt`, so `sessionHours: false` renews nothing.
- **The clock offset** comes from the sign-in: the server's time then was `expiresAt` less 15 minutes. The waits on the list and the session's end are read through it, and a wait never shows below 0.
- **The warning** shows from 10 minutes before the session's end on the page's clock, and never without `endsAt`.
- **Drafts** are kept per `target`, in the page's memory only, across new messages, other chats, views and renewals. A reply keeps its ID while its text is the one it was sent with, so a resend after `busy` or a lost connection stores it once. A sign-out forgets the drafts.
- **A second person** is asked in the page before their first reply to a live chat whose `by` isn't their own name. There is no question for a waiting chat, or after their own stored reply.
- **The thread** renders the chat's lines and the bot's reason and summary under their message, through a slot of the console's `Thread`, which keys messages by ID when they have one.
- **An open chat fits the window,** so the reply field shows without scrolling the page, and only the messages scroll. The console's footer, the view's lead and the explanation of Taking chats give way to it. On a screen 900 pixels wide or less, the chat also takes the place of the list, of Taking chats and of "Turn on alerts", and the view's heading stays for screen readers only. On a wider screen the list scrolls beside the chat, and Back to the list shows only for a chat that left the list. Below a minimum height the page scrolls.
- **Budgets** (ADR-0049): the page 29,696 → 31,744 B, for the poll, the count and the view's styles, which count with the page since the console's CSS isn't split. The Live chunk has a budget of its own, 7,168 B. BUDGETS.md has the details.
- **The end-to-end tests** are in `e2e/`, not `site/e2e/` as the build table says, against a route of their own, `site/app/api/e2e-console`, which answers 404 unless `ASKDARE_E2E_CONSOLE` is set.

## As built in 0.10-j5

`slackLiveChannel()` implements `post` (decision 1), so a reply written in the console shows in the chat's Slack thread. Where the code settles what the decision left open:
- **The label** is a bold "From the admin console" over a quote with the reply, as the visitor's messages have "Visitor" (ADR-0044, decision 8). With a name, which core passes only for a bot with `handoff.live.names`, it reads "From the admin console, by Anna Kowalska". The name is put on one line and cut at 64 code points, as core's `personName` counts them.
- **The reply shows as typed,** line breaks kept. Its Markdown isn't converted to Slack's formatting, and nothing in it is parsed, so a `<!channel>` notifies nobody and nothing is linked.
- **Notifications get one line:** the label, a colon and the reply, with line breaks and runs of blanks as one space.
- **The cut at 4,000:** the line once escaped, and the quote, are each cut at 4,000 UTF-16 code units and then end with "…". Core refuses longer replies, so only the label and the escaping can push a reply past it.
- **A quote Slack refuses** (`invalid_blocks`, `invalid_blocks_format` or `msg_blocks_too_long`) goes as the labelled line alone, as the visitor's messages do.
- **One `429` retry,** after its `Retry-After`, within core's 10 seconds. Any other failure is thrown, and the reply stays stored.
- **A ✅ on the post ends the chat,** as on any message of the thread. The instance that posted it needs no `conversations.replies` call for a ✅ while it still remembers the thread (up to 2,000 posts). Another instance reads the thread once, as for any message it didn't post.
- **Slack's event for the post is dropped** in `receive` by its `bot_id`, as the add-on's other posts are, so the reply never reaches the visitor twice.
- **`INSTRUCTIONS` is unchanged.** No such post starts with "Visitor", whatever the name or the reply, so its rule still holds.
- **Not yet seen in a real workspace:** the case in `slack.smoke.ts` is written, not run.

## As built in 0.10-j6

Decision 8: `handoff.live.join`, Join chat in the console's review, and the visitor's chat looking for a person. A bot without the option behaves as before. Where the code settles what the decision left open:
- **The first message joins.** Join chat in the review shows a field, and its first message writes the chat's `live` note, the person's note and the message in one append, as a first reply to a waiting chat does. The target comes from one function, today always a new `console:` target. ADR-0054's `mirror` will name its thread's target there. The list's entry is written before the answer, `live` and opened now, with `by` set to the colleague's name whatever `names` says. The visitor sees the name only with `names`.
- **The outcomes** of the action `live-join` (`{ reference, id, text }`, with a reply's limits): `stored` with the chat as the Live view lists it, `busy` while a turn holds the conversation, `open` for a chat that waits, goes on or is out of reach, which stays as it is, and `deleted` for a conversation the store no longer has. The ID is claimed under a reply's key, so a resend of a stored ID answers `stored` without a chat and appends nothing, and `onAction` hears `join` and `reply` again, as for a resent reply. Once a join has claimed its ID, it counts toward its subject's 60 replies a minute, whatever it then answers. A resend of a stored ID doesn't count.
- **The hold.** A join takes the conversation's hold, as every turn of a bot with live chat does, so an answer that is streaming finishes first and its writes never meet the person's note halfway. While a turn holds it, the join answers `busy` and frees its ID, and the page sends it again with the same ID every 3 seconds for up to 3 minutes. `turn/item-turn.ts` doesn't change.
- **Not a handoff.** A join counts no handoff, writes no admin count, and tells neither `onHandoff` nor `notify`. It asks neither `available` nor the desk, as decision 9 says joined chats aren't counted.
- **The 10 minutes are the review's only.** The review offers Join chat when the bot is among the session's live bots and can join, the conversation isn't the playground's or eval's, no chat waits, goes on or is out of reach, and the last activity is less than 10 minutes old: the newest of the conversation's `updatedAt`, its history messages' times and its transcript records' times. The action doesn't check the 10 minutes again. On OpenAI's store, `updatedAt` is the creation time and the history carries no times, so only transcript records show activity there: without `admin.transcripts`, Join chat shows only in the first 10 minutes of a conversation. The status is read only for a bot that can join, so other reviews cost no extra read.
- **Refusals.** The route refuses to load for a bot with `join` and no `admin.console.live`, and with the code's `answerIn: 'channel'`, naming both options. The console's stored `answerIn` and `enabled` (ADR-0057) are never refused: while the bot's effective place leaves the console out, or its live chat is off, the review has no Join chat and `live-join` answers `404`. So do a bot without `join`, the playground's and eval's conversations, and a role or scope too low.
- **The names.** The public configuration's field is `liveJoin: { checkSeconds? }`, and the sentence is the text `handoff.joinNotice` ("People from our team can read this chat and join it.", in seven languages). ADR-0054 called it `handoff.mirrored`. With `notice` on, the server appends it to `disclosure.text`, after the site's own words, so it costs the bundles nothing. `askdare doctor` warns when it is off, and when `widget.disclosure` is `false`.
- **`liveJoin` is sent for every bot with `join`,** with `checkSeconds` only when it is a number. A message the server hands to the person (`409 live_chat`) then also shows the joined line with `checkSeconds: false`, since the chat knows that a person may join.
- **The visitor's chat** reads `POST /live` every `checkSeconds` while it runs, a conversation exists, the page is visible, no answer streams and it knows of no live chat, for 10 minutes after the last message: the newest time shown, or when it loaded the conversation, sent a message or received one. It reads once at once when the page shows again, also after the 10 minutes. Once it knows a chat, the 3-second reads take over. Such a read that finds `live` puts the state on the latest answer or reply the chat knew, never on the visitor's own message, with the line after it. One that finds `waiting` puts the state there with no line, and one that finds `ended` or `missed` changes no state.
- **The history** starts a chat at a join's note when no chat is open on the page: the newest answer before it, a missed chat's offer entry included, carries `live`, and later states replace it there. A long chat's copy of the note never starts one.
- **The Live view after a join.** A first `stored` opens the Live view on the chat, before the list holds it. A resend's `stored` shows the list and says "Your message was sent." Joining a missed chat from the Live view is a follow-up: the review joins it.
- **The read saved.** `POST /live` without a message reuses the conversation it read for its first attempt (ADR-0054, decision 5), so a read costs two store reads, not three. Every attempt after a conflict reads it again.
- **Budgets** (ADR-0049): no budget changes. The console's page grows from 31,932 to 32,034 B, inside the 33,792 B that ADR-0057's r3 set, and the Live chunk from 5,662 to 6,309 B, inside its 7,168. The React entry grows by 241 B, headless by 251 B, embed by 256 B and the chat app by 264 B, all within their budgets.
- **Consent** (ADR-0050) isn't built. Whichever lands second makes its built-in text name the team as a reader for a bot with `join`.

## Settled with the maintainer

On 2026-12-25, as recommended:

1. **Slack and the console work together,** and either answers (decision 1).
2. **Reviewers may answer by default** (decision 4), with `role` for stricter teams.
3. **A console stays signed in for up to 8 hours while open** (decision 4), with 1 to 24 as an option.
4. **Without Slack and without a notice, a person is offered only while the console is open** (decision 6).
5. **Joining without a request** (decision 8) is the last task, and `checkSeconds` and `notice` move from ADR-0054's `mirror` to the shared `join`.
