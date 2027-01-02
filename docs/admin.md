# Admin console and dashboard

askdare can keep a record of how your bots are used and show it to you in a console served by the chat route: each bot's resolved configuration, `doctor`, a playground, the conversations, and, with `@boldare/askdare-admin`, a dashboard of cost, ratings, unanswered questions, leads and handoffs ([ADR-0016](adr/0016-admin.md), [ADR-0032](adr/0032-admin-store.md)). With `admin.console.live`, your team also answers live chats there ([Live chat in the admin console](handoff.md#in-the-admin-console)). Everything is off until you turn it on, and it needs no route, sign-in or database table of its own besides the store.

| Part | What it is | Needs |
| --- | --- | --- |
| The admin store | Where askdare writes each turn's counters, ratings and, if you choose, transcripts | `admin.store`: `postgresAdminStore()`, `upstashAdminStore()`, or `memoryAdminStore()` for development |
| The console | A page at `<basePath>/admin`: bots, doctor, playground, conversations, and live chats with `admin.console.live` | `admin.console`, and `ADMIN_SECRET` or a list of allowed users |
| The dashboard | Charts and lists inside the console | `@boldare/askdare-admin`, and an admin store |

## What the console is

The console is a page your chat route serves, at `<basePath>/admin`, next to the chat itself. It is for the site's owner and the team that runs the bots, not for visitors: nothing in the chat links to it, and it opens only with `ADMIN_SECRET` or your own sign-in ([step 3](#3-sign-in)). It has nothing of its own to install, host or keep: it reads your bots from `askdare.config.ts` and the records from your admin store.

![The console's sign-in page: the askdare logo, "Admin console" and an empty field for the admin secret.](../site/public/console/sign-in.png)

Once signed in, it has up to seven views, in this order ([What the console shows](#what-the-console-shows) has the details). Each user sees those of their role ([Roles](#roles)):

- **Live:** the live chats of visitors who asked for a person, answered from here. It comes first, and shows only to users who may answer, in an app with `admin.console.live` ([Live chat in the admin console](handoff.md#in-the-admin-console)).

- **Bots:** what each bot runs with, as the server resolved it, from the model and instructions to the forms and the widget. Read-only.

  ![The Bots view: a list of bots on the left, and the demo bot's model, knowledge, tools, voice and attachments, its instructions and its versions.](../site/public/console/bots.png)

- **Doctor:** checks every bot with this server's OpenAI key and stores, as [`npx @boldare/askdare doctor`](cli.md) does in a terminal.

  ![Doctor after a run: every bot passed, and two warnings about stores kept in memory say what to use instead.](../site/public/console/doctor.png)

- **Playground:** talk to a bot as a visitor would, before you change the live chat.

  ![The playground: a question about the Business plan to the demo bot, and its answer with bold text and a list.](../site/public/console/playground.png)

- **Tests:** each bot's test cases, run from the console ([Tests](#tests)).

- **Conversations:** what visitors asked and how the bots answered, with their ratings, the forms the bot showed and the handoffs.

  ![A conversation under review: the visitor asked for a demo and got the lead form, then asked where the data is stored and asked for a person, so the handoff form was sent and the handoff reached the team.](../site/public/console/review.png)

- **Dashboard:** with [`@boldare/askdare-admin`](#4-add-the-dashboard), cost, ratings, unanswered questions, leads and handoffs over time.

  ![The dashboard's overview: tiles for cost, new conversations, turns, ratings, unanswered questions, leads, handoffs and the resolution rate, and a table by day.](../site/public/console/dashboard.png)

It follows the system's light or dark mode, and works on a phone.

![The Bots view on a phone: the bots as a row of chips above the demo bot's settings.](../site/public/console/bots-phone.png)

All the screenshots are of the [askdare website](https://askdare.vercel.app)'s demo bots, for Brightloop, a fictional company, with made-up conversations.

**[Open the demo console](https://askdare.vercel.app/demo-console)** to try it without installing anything: a `reviewer` ([Roles](#roles)) on a month of made-up conversations, ratings, leads and handoffs. It shows every view that only reads, the bots, the conversations and the dashboard; doctor and the playground are a `developer`'s.

## Try it locally

Is the chat already running on your machine with `npm run dev`? Then the console takes about two minutes, with the memory admin store, which forgets its records when the server restarts:

1. Make an admin secret and add it to `.env.local`:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

   ```bash
   # .env.local
   ADMIN_SECRET=…
   ```

2. Turn on the console where you create the chat handler, in `app/api/chat/[...path]/route.ts` if `init` made it:

   ```ts
   import { memoryAdminStore } from '@boldare/askdare';
   import { createChatHandler } from '@boldare/askdare/next';
   import { bots } from '../../../../askdare.config';

   export const maxDuration = 300;

   export const { GET, POST, DELETE } = createChatHandler({
     bots,
     admin: { store: memoryAdminStore(), console: {} },
   });
   ```

3. Restart `npm run dev`, open http://localhost:3000/api/chat/admin, paste the secret and press **Sign in**. Then try each view:
   - **Bots:** what each bot runs with, as the server resolved it.
   - **Doctor:** press **Run doctor** to check every bot with your OpenAI key.
   - **Playground:** ask a bot something. Its conversation is deleted when you leave the view.
   - **Conversations:** chat a few times with the button on http://localhost:3000, then come back to read them.

Next, each covered further down:
- **Keep the records:** a Postgres or Upstash admin store ([step 1](#1-choose-an-admin-store)).
- **Keep what visitors wrote, for reviews:** `admin.transcripts: true` ([what the admin store keeps](#what-the-admin-store-keeps)).
- **Sign in with your app's own users:** `console.allow` ([step 3](#3-sign-in)).
- **Cost, ratings and unanswered questions:** the dashboard ([step 4](#4-add-the-dashboard)).
- **Answer live chats here:** `admin.console.live` ([Live chat in the admin console](handoff.md#in-the-admin-console)).

## 1. Choose an admin store

askdare writes the records itself, from the same reports your `onUsage`, `onFeedback` and `onTranscript` hooks get, after the response, so they never delay an answer. Your hooks keep working as before. Deleting a conversation deletes its records, and `sweep()` applies the retention ([step 5](#5-sweep-on-a-schedule)).

| Store | Package | Use it when |
| --- | --- | --- |
| `postgresAdminStore()` | `@boldare/askdare-postgres` | You have Postgres, or keep conversations there already ([Own your data](own-your-data.md)). Run `npx askdare-postgres migrate` first: the `admin` part creates the `askdare_admin_` tables, and on an upgrade from askdare 0.7 adds the [prompt version](prompt-versions.md) to them |
| `upstashAdminStore()` | `@boldare/askdare-upstash` | You have no SQL database. The same Upstash database as your [shared limits](deployment.md#vercel) |
| `memoryAdminStore()` | `@boldare/askdare` | Development and tests. Every instance has its own and a restart forgets it; production warns |

Each reads its connection like the add-on's other stores: `DATABASE_URL`, or `{ url }` or `{ pool }`, for Postgres; `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`, or `{ url, token }` or `{ redis }`, for Upstash. See the [Postgres](https://github.com/boldare/askdare/tree/main/packages/askdare-postgres#admin-store) and [Upstash](https://github.com/boldare/askdare/tree/main/packages/askdare-upstash#admin-records) READMEs for their options.

**Upgrading from 0.9 with Postgres:** run `npx askdare-postgres migrate` before you deploy, also when you use none of what is new. Until then, deleting a conversation and `sweep()` fail, a visitor's own delete included, and turns aren't recorded. Upstash needs nothing.

**Upgrading from 0.7:** records written before 0.8 read as the `default` [prompt version](prompt-versions.md). Postgres needs `migrate` once, and then filters every view by version, the old records included. Upstash needs nothing; its conversation and rating lists filter by version from the upgrade on, so records from before show only without a version filter. The daily totals filter by version in both.

## 2. Turn on the console

A route file may export only HTTP methods, and the sweep in step 5 needs the handlers too, so create them in a module of their own:

```ts
// lib/chat.ts
import { createChatHandler } from '@boldare/askdare/next';
import { postgresAdminStore, postgresConversations } from '@boldare/askdare-postgres';
import { bots } from '../askdare.config';

export const chat = createChatHandler({
  bots,
  conversations: postgresConversations(),
  admin: {
    store: postgresAdminStore(),
    console: {},
  },
});
```

```ts
// app/api/chat/[...path]/route.ts
import { chat } from '../../../../lib/chat';

export const maxDuration = 300;
export const { GET, POST, DELETE } = chat;
```

Generate an admin secret, at least 32 random characters, different from `CHAT_SECRET` and `IDENTITY_SECRET`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

```bash
# .env.local
ADMIN_SECRET=…
```

Run the app, open `http://localhost:3000/api/chat/admin`, type the secret and press **Sign in**.

- **Without `admin.console`,** every `<basePath>/admin…` path answers `404` like any unknown path. Without `admin` at all, nothing is recorded.
- **Without `ADMIN_SECRET` and without `allow`,** the console answers an error, and in development the server log says which is missing. The secret is read on the first request, so `next build` doesn't need it.
- **Keep the console out of your `proxy.ts` matcher,** like the rest of the chat route. It sets its own headers.
- **`admin.console.times`** sets where and how messages show their time ([ADR-0058](adr/0058-message-times.md)): `true`, `false`, `'live'`, `'all'` or `{ show, messages, days, groupMinutes, clock }`. The defaults are `show: 'all'` in the console, `messages: 'group'` (`'each'`, `'hover'` or `false`), `days: true`, `groupMinutes: 5` (1 to 60) and `clock: 'auto'` (`'12h'` or `'24h'`), which is the 12-hour clock of the console's English.
- **`admin.console.live`** lets your team answer live chats in the console's **Live** view, without Slack or beside it ([ADR-0055](adr/0055-live-chat-from-the-console.md)): `true`, or an object of options. The guide is [Live chat in the admin console](handoff.md#in-the-admin-console), and every option's default and range are in [its table](handoff.md#the-consoles-options). It needs an admin store with `liveChats`, which the three stores have. Off by default.
- **`admin.console.live.settings`** lets the people who answer change each bot's live chat settings without a deploy ([ADR-0057](adr/0057-live-chat-settings-in-the-console.md)): `true`, or `{ role, fields }`. `fields` lists which of `enabled`, `answerIn`, `waitMinutes`, `idleMinutes`, `names` and `message` can change, all by default. The model reads `message` too, so leave it out of `fields` for a `role` that shouldn't influence the bot's answers. The code gives each value, and a saved one applies on every instance within 30 seconds. It needs an admin store with `liveSettings`, which the three stores have. Off by default.
  - **Settings** is a toggle beside **Taking chats** in the Live view, for users who may answer live chats. It takes the place of the list and the open chat, and brings them back when pressed again. Unsaved edits are dropped when it closes.
  - Each bot has one form and one **Save**, which sends only the fields that changed. Each field shows the code's value, the saved one, and who changed it and when.
  - **Use the code's value** saves that one field at once, and keeps the form's other edits.
  - A field outside `fields` shows as set in code, with the code's value and no control.
  - When someone else saved since the form was read, nothing is saved. The other change shows first, and the fields you edited keep your values.
  - `message` shows only for a bot with `handoff.unavailable`. It replaces that bot's words while nobody is available, and after a missed chat.
  - `enabled: false` takes the path of a time when nobody is available ([While nobody is available](handoff.md#while-nobody-is-available)). A chat that is open goes on.

The conversation store is the one the chat uses: the default (OpenAI's Conversations API) works too, but only your own store can be [swept](#5-sweep-on-a-schedule).

## 3. Sign in

There are two ways in. Use one or both.

**The secret.** Whoever knows `ADMIN_SECRET` signs in by typing it. It is a separate secret because it is typed into a browser, while `CHAT_SECRET` mints every token. The page keeps it in memory only. To end every session, change the secret: sessions signed with the old one stop at their next request.

**Your own sign-in.** List the users who may sign in, by the ID your app knows them by, and let an admin page of yours, behind your own sign-in, send them to the console with a short-lived identity token:

```ts
// lib/chat.ts
admin: {
  store: postgresAdminStore(),
  console: { allow: ['user_123', 'user_456'] },
},
```

```tsx
// app/(internal)/admin/page.tsx: behind your app's own sign-in
import { SignJWT } from 'jose';
import { requireStaff } from '@/lib/auth'; // your own check

export const dynamic = 'force-dynamic';

export default async function AdminPage() {
  const user = await requireStaff();
  const token = await new SignJWT({ name: user.name }) // shown to colleagues in live chats
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id) // must be in admin.console.allow
    .setAudience('askdare:admin')
    .setIssuedAt()
    .setExpirationTime('5m') // at most 10 minutes
    .sign(new TextEncoder().encode(process.env.IDENTITY_SECRET));
  return <a href={`/api/chat/admin#identity=${token}`}>Open the askdare console</a>;
}
```

- The token is signed with `IDENTITY_SECRET`, as for [signed-in visitors](identity.md), with the audience `askdare:admin`, which no bot ID can have, so no visitor's token opens the console. `allow` needs `IDENTITY_SECRET`; without it, only `ADMIN_SECRET` signs in, and the server log says so once.
- The token travels in the URL's fragment, which reaches neither the server, nor its logs, nor a `Referer`, and the console removes it from the address bar at once.
- Removing a user from `allow`, or changing their role or bots ([Roles](#roles)), ends their sessions at their next request.
- A list such as `['user_123', 'user_456']` makes each user a `developer` on every bot: what everyone could do before roles. To give someone less, or more, use a map ([Roles](#roles)). `ADMIN_SECRET` always signs in as an `owner` on every bot.
- **`name`** is the colleague's name for [live chat](handoff.md#who-answers-and-their-names). askdare reads it only with `admin.console.live`, and cleans it to one line of at most 64 characters of letters, digits, spaces and `.'’-`. Colleagues see it in the console, and visitors only for a bot with `handoff.live.names`. A `name` over 200 characters makes the identity token invalid, so the sign-in fails. Without `name`, the colleague has none, as with `ADMIN_SECRET`.

Either way, the console then holds a session token for 15 minutes, in memory, sent with every request. It sets no cookies and stores nothing. A reload or a sign-out signs in again.

**Users who may answer live chats** stay signed in longer, while the console is open, so that a half-written reply isn't lost:

- The page renews the token 12 minutes after each token arrives. Each renewal checks the user, role, bots and secrets again, and skips the sign-in limits.
- This lasts until `admin.console.live.sessionHours` after sign-in, 8 hours by default. The Live view warns from 10 minutes before the end.
- A reload or a sign-out signs in again, and loses the drafts.
- The references to conversations of such a session last to its end, not its token's.
- `sessionHours: false` keeps 15 minutes and no renewal.

Sign-ins are limited to 5 a minute per IP address, which is what slows guessing down, so make the secret with the command above, never by hand. Wrong credentials are also counted across the app: after 20 in an hour, further wrong ones answer `429`, and a right one still gets in, so strangers can't use up your team's sign-ins. People behind one address share its limit, and so does everyone when the app can't read the client IP: set [`trustProxy`](route-handler.md#trustproxy) for your host. The kill switch (`ASKDARE_DISABLED`) refuses them all. askdare checks every request itself, whatever your own sign-in did.

## What the console shows

| View | What it shows |
| --- | --- |
| **Live** | With `admin.console.live`, for users who may answer ([Live chat in the admin console](handoff.md#in-the-admin-console)). The waiting, live and missed chats of their bots, with the bot, how long the visitor waits and who answers. Open one to read the whole chat, with the bot's reason and summary when the model asked for a person. Reply, **End chat** to bring the bot back, and **Done** to take a missed chat off the list. **Taking chats** tells askdare that someone is there. **Turn on alerts** plays a tone for each new waiting chat and, only while the tab is hidden, shows a notification "A visitor is waiting" with the bot's ID. The number of waiting chats shows on the tab and in the page's title. Drafts are kept per chat, in the page's memory only. With `settings`, **Settings** shows each bot's live chat settings |
| **Bots** | Each bot's resolved configuration, one bot at a time: the model, the instructions as the model gets them (every [prompt version](prompt-versions.md)'s, with its share of new conversations), tool names, knowledge, limits, guardrails, origins, widget settings and texts per language, in sections you open. Built from a fixed list of fields: secrets, keys, hooks and environment values never appear |
| **Doctor** | The same checks as `npx @boldare/askdare doctor`, shown bot by bot as each is checked |
| **Playground** | A chat with any bot, through the normal path with the bot's limits and budgets, its answers rendered as the chat renders them. Its turns reach your `onUsage` and are recorded as the console's, so the dashboard leaves them out. The bot can hand off and show forms as in the chat, but nothing reaches your `onHandoff` or `onLead`: a handoff shows what `onHandoff` would have got, and a form shows read-only, since forms are sent from the chat. A bot with [prompt versions](prompt-versions.md) gets a version picker: the conversation runs on the version you pick, and is recorded with it. Its conversation is deleted when you start a new one or leave, as far as the browser allows; retention removes the rest |
| **Tests** | Each bot's test cases from `eval.cases`, run one at a time or all through the same path as `npx @boldare/askdare eval`, with the answer, its sources and tools beside every check's verdict and reason ([Tests](#tests)) |
| **Conversations** | With an admin store: visitors' or the playground's conversations, by date or by tokens, or only those with a 👎. Open one to read it, from its stored transcript or, without one, from the conversation store, with where a handoff or a form happened while the conversation store still has it, and which answers the visitor rated 👎, with their comment. Messages show a separator per day and a time under each group, but none for messages read from OpenAI's store, which doesn't keep when they were written. A stored transcript also says which answers are AI-generated, redacted ones included, and names the model when only one answered for that bot and prompt version that day. A review also shows what the visitor wrote to a person in a live chat. For a user who may answer live chats, the review of a visitor's conversation of a bot with `handoff.live.join` has **Join chat** while the conversation was active in the last 10 minutes and no chat waits or goes on: the first message joins the chat, and the Live view opens on it. From a 👎 answer, a `reviewer` can draft a test case ([Drafting a test case](#drafting-a-test-case-from-a-rated-answer)). An `owner` can delete it from there ([Deletion requests](#deletion-requests)) |
| **Dashboard** | With `@boldare/askdare-admin` (next step) |

The browser never gets a conversation's ID: lists carry references sealed to your session, which stop working when it ends. Every text from a conversation is shown as text, never as HTML.

Each user sees the views of their role, and only the bots in their scope ([Roles](#roles)).

## Roles

Everyone who signs in has one of four roles, each including the one before ([ADR-0034](adr/0034-console-roles.md)):

| Role | Sees and does | Spends tokens | Changes or erases data |
| --- | --- | --- | --- |
| `viewer` | The dashboard's daily totals: cost, turns, ratings counted, unanswered questions, leads, handoffs and the resolution rate, and the comparison of [prompt versions](prompt-versions.md). Nothing about one conversation or one visitor | No | No |
| `reviewer` | Also the conversations and their reviews, the dashboard's lists, the 👎 answers with their comments and stored transcripts, the **Bots** view, and drafting a test case from a 👎 answer, which the page builds and nothing stores. With `admin.console.live` and its default `role`, also the **Live** view and answering live chats | No | No, except replies in live chats with `admin.console.live` |
| `developer` | Also **Doctor**, the **Playground** and the **Tests** view, as everyone could before roles | Yes, within each bot's limits and budgets | Only its own playground conversations, and replies in live chats with `admin.console.live` |
| `owner` | Also deleting a conversation with its records and files ([Deletion requests](#deletion-requests)), and any later action that erases or changes stored data | Yes | Yes |

Give each user a role, and optionally limit them to some bots, with a map in `allow`:

```ts
// lib/chat.ts
admin: {
  store: postgresAdminStore(),
  console: {
    allow: {
      user_1: 'owner',
      user_2: { role: 'reviewer', bots: ['support'] },
      user_3: 'viewer',
      agency_client: { role: 'owner', bots: ['client-bot'] },
    },
    dashboard: adminDashboard({ prices }),
  },
},
```

- **A user limited to some bots** sees only those bots' configuration, records and totals: the dashboard's totals are sums over their bots, never the whole app. `doctor` and the playground run on their bots only. Lists show one bot at a time, which the console asks them to pick when they have several. Without `bots`, a user sees every bot, including records of bots you have since removed.
- **A bot ID no bot has** is said once in the server log. The user sees nothing for it until records under that ID exist, so one typo doesn't lock anyone out.
- **An unknown role, `bots: []` or an unknown key** in a user (such as `bot` for `bots`) is a setup error: the console answers an error until it is fixed, rather than guess. It is checked on the console's first request, so `next build` passes.
- **A change takes effect at the user's next request:** changing a user's role or bots ends their sessions, and they sign in again to get the new ones.
- **What a role can't use is hidden, and refused:** askdare checks the role and the bots on every request, whatever the page shows. A refused request answers `404`, as an action or a conversation that doesn't exist.
- **With `admin.console.live`,** its `role` (`'reviewer'` by default) is the least role that may answer live chats, for the bots in scope ([ADR-0055](adr/0055-live-chat-from-the-console.md), decision 4). So by default a `reviewer` writes to visitors. Set `role: 'developer'` for reviewers who only read.
- **With `admin.console.live.settings`,** reading the settings needs `admin.console.live.role`. Saving them needs the higher of `admin.console.live.role` and `settings.role` (`'owner'` by default), for the bots in scope. A user who may answer live chats but has a lower role reads them only.
- **Users and roles stay in your app.** askdare has no user list, invitations or role editing: you grant access by editing `allow` and deploying. There is no role claim in the identity token: the map is the one place that says who may do what, and it shows every grant in code review.

## Tests

The **Tests** view runs the test cases you keep in your repository ([Testing answers](eval.md)) from the console, for a `developer` and up. Pass the case files to the handler; Next bundles them, so askdare reads no files:

```ts
import support from '@/evals/support.eval.json';

createChatHandler({ bots, admin: { store, console: { allow } }, eval: { cases: [support] } });
```

- **Pick a bot, then run one case or all of them.** All runs one case at a time. Each result shows the answer as the chat renders it, its sources with their knowledge paths, the tools it called, its tokens and time, and every check's verdict with a short reason, warnings included. Results stay in the page: baselines and regressions are the CLI's.
- **They are real turns.** They run through the eval path (`source: 'eval'` in `onUsage`, no admin records, nothing delivered for handoffs and forms, the conversation deleted after the run), and count against the playground's limits for you and each bot's budgets. When a limit asks to wait a short while, **Run all** waits and carries on.
- **A bot with [prompt versions](prompt-versions.md)** gets the playground's **Version** picker: the cases run against the version picked, the bot's own by default, never the experiment's split, and each result names its version. Picking another version clears the results, which belong to the version that ran. Results aren't compared across versions here; `askdare eval --version` does that ([Testing answers](eval.md#prompt-versions)).
- **A draft case** (`"draft": true`) is listed and can't run until someone reviews it and removes the marker.
- **Without `eval.cases`,** the view says how to add them. A case file that isn't valid is a setup error the server log names.

## Drafting a test case from a rated answer

The best new cases come from answers visitors rated 👎. In a review, a 👎 answer shows the visitor's comment and, for a `reviewer` and up, **Draft a test case**. The page builds a case file from what the review shows: the bot, its language and the visitor's turns up to that answer, with an empty `expect` and `"draft": true`.

- **Personal data the page can recognize becomes a placeholder** before you see it: email addresses (`[email]`), phone numbers (`[phone]`), URLs with a query string (`[url]`) and runs of six digits or more (`[number]`), highlighted for you to check. Names, addresses and anything else in a visitor's words are yours to find. askdare keeps no identity with a conversation, so when the visitor was signed in the draft says so: check for their name or account details yourself.
- **The comment and the bad answer are shown beside the draft, never copied into it.** What the answer should have done is your judgment: write it in `expect`.
- **Copy or download it,** then add it to `evals/`. Nothing is stored or sent, and there is no way to draft many at once. `askdare eval` refuses a file with a draft case until you remove `"draft": true`, which says you reviewed it.
- **The language** is the bot's. A bot whose language is `auto` follows each visitor, and the conversation's language isn't stored: the draft says `en` and asks you to check it.
- **A turn with files** can't be part of a case: turns that were only a file are left out, and the draft says how many had files.
- **The 👎 is found** among the bot's ratings of the days the conversation was active and the day after. A rating given later, or on a very busy bot one past the first 500 👎 of those days, isn't marked.

## 4. Add the dashboard

```bash
npm install @boldare/askdare-admin
```

```ts
// lib/chat.ts
import { adminDashboard } from '@boldare/askdare-admin';

export const chat = createChatHandler({
  bots,
  conversations: postgresConversations(),
  admin: {
    store: postgresAdminStore(),
    transcripts: true,
    retentionDays: 30,
    console: {
      allow: ['user_123'],
      dashboard: adminDashboard({
        // What you pay per million tokens, by model ID, in your currency.
        prices: { 'your-model-id': { input: 1.25, cachedInput: 0.125, output: 10 } },
        // Only for bots with webSearch: what you pay per 1,000 web search calls.
        toolPrices: { webSearch: { per1000Calls: 10 } },
      }),
    },
  },
});
```

The dashboard has no route, sign-in or storage of its own: the console serves it, checks access and passes it the store. Its **Dashboard** view shows, for the last 7, 30 or 90 days, for all bots or one:

- **Cost** per bot, day and model, from your `prices`. A model without a price shows its tokens and "no price". askdare keeps tokens, not money, and holds no price table: OpenAI changes prices, and you know what you pay. The exception is [OpenRouter](providers.md#costs), which reports what it charged: a row shows that charge instead of your price, in US dollars, so give your `prices` in US dollars too if you use both. It shows as "at least" a sum when a turn broke off in a model call or tried one again, since OpenRouter may have billed a call that never said so; the key's activity page has the full amount. The most expensive conversations always use `prices`. A price's `cachedInput` prices input tokens read from the prompt cache, and its `cacheWrite` input tokens written to it. Without them, those tokens cost as much as other input, so a model that charges more for cache writes shows a cost below its bill. The dashboard prices the tokens of a day or a conversation, never of a single call, so a model whose price per token changes with the prompt's length gets the single price you give. When another model took over a turn, such as after a refusal on Claude with [`refusalFallback`](https://github.com/boldare/askdare/tree/main/packages/askdare-anthropic#another-try-after-a-refusal), the declining model's tokens get a row of their own with no turn, priced at that model. The conversation list then shows no price for that bot in the range, since the bot used more than one model.
- **Web search** for bots with [`webSearch`](knowledge-base.md#web-search-as-a-fallback): the searches OpenAI billed and their fee, from `toolPrices.webSearch.per1000Calls`, as a tile of its own and a column by bot and model and by version. The costs include the fee; without the price, the searches are counted, their fee shows "no price" and the costs leave it out. Copy the price per 1,000 calls from [OpenAI's pricing](https://developers.openai.com/api/docs/pricing) (the "Tools" table); the search content's tokens are already in the model's cost. Turns recorded before 0.9 have no count and read as none. See [Costs](costs.md#web-search).
- **Conversations, turns, 👍 and 👎** per day. The **Turns** tile also counts the failed turns, and the turns that moved to a [fallback model](providers.md#a-fallback-model) when there were any, such as "3 failed · 2 moved to a fallback model". A turn that moved counts on the row of the fallback's model. Turns recorded before 0.10 read as none moved.
- **Unanswered questions:** completed answers without sources from bots with knowledge, plus withheld and failed ones. A heuristic, and the dashboard says so.
- **Leads and handoffs** per day, handoffs by outcome, and the **resolution rate**: the share of new conversations without a handoff, per day.
- **The most expensive conversations,** and **the 👎 answers with the visitors' comments.** Open one to review the conversation.
- **[Prompt versions](prompt-versions.md):** once you pick a bot, a **Version** filter narrows every view to one of its versions, and the **Versions** view compares them side by side: conversations, turns, cost (web search included), ratings, the unanswered share, the handoff rate, leads and the first day each version answered, every rate next to its n. See [Reading a comparison](prompt-versions.md#reading-a-comparison).

`dashboard` needs `admin.store`; the route doesn't load without it. Playground turns are left out.

## 5. Sweep on a schedule

Records are kept for `admin.retentionDays` (default 30, at most 400). Nothing deletes them until your app calls `sweep()`, which `createChatHandler` returns next to `GET`, `POST` and `DELETE`. In one call it deletes conversations idle for `idleDays` (with a store that can list them, not OpenAI's), with their files and admin records, then admin records older than `admin.retentionDays`, and daily totals older than 400 days.

```ts
// app/api/cron/sweep/route.ts
import { chat } from '../../../../lib/chat';

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return new Response(null, { status: 401 });
  }
  // { conversations, files, records, more }: with `more`, the next run continues.
  return Response.json(await chat.sweep({ idleDays: 30, signal: request.signal }));
}
```

```json
{ "crons": [{ "path": "/api/cron/sweep", "schedule": "0 3 * * *" }] }
```

That goes in `vercel.json`; on Heroku, call `chat.sweep()` from [Heroku Scheduler](https://devcenter.heroku.com/articles/scheduler). [Own your data](own-your-data.md#8-sweep-old-conversations) covers the sweep in full. `askdare doctor` warns when an admin store holds records older than `admin.retentionDays`, which means the sweep isn't running. The retention is set only there: askdare passes it to the store with every record it writes, and Upstash keys also expire on their own after it, as a backstop.

## What the admin store keeps

| Record | Holds | Written | Deleted |
| --- | --- | --- | --- |
| Turns | Bot, model, tokens, duration, outcome, step count, tool names and outcomes, number of sources, what output checks decided. No text | Every turn | With the conversation, or after `retentionDays` |
| Ratings | 👍 or 👎 per answer, and the comment the visitor wrote | When a visitor rates an answer | The same |
| Transcripts | The visitor's message after `onInput`, the number of files, the answer they saw after output checks, its sources | Only with `admin.transcripts: true` | The same |
| Daily totals | Per bot, prompt version, day and model: turns, failures, unanswered, tokens; per bot, prompt version and day: conversations, ratings, leads, handoffs by outcome. No conversation, visitor or text | Every turn, rating, lead and handoff | After 400 days; not when a conversation is deleted |
| Live chat settings | Per bot, the values saved in the console's live chat settings, and the colleague's name and time of each field's last change. No visitor's data | Only with `admin.console.live.settings`, when someone saves | Never by a sweep or a deleted conversation: a field changes when someone saves it again |
| Live chats | Per chat on the console's list: the bot, the conversation's ID, the target, the state (`waiting`, `live` or `missed`), when it opened, its last activity and the name of the colleague who answers (`by`). No text and no visitor's name | Only with `admin.console.live`, when a chat opens or changes | When the chat ends, when the conversation is deleted, or by the sweep once its last activity is past `retentionDays`. A missed chat stays until someone marks it done, and a bot keeps its newest 200 missed chats |

Every record but the live chat settings and the live chats carries the [prompt version](prompt-versions.md) that answered, `default` unless the bot names its own. Every record but the daily totals, the live chat settings and the live chats carries the bot, the conversation's ID in your conversation store, the visitor's pseudonym (the HMAC `onUsage` reports, never a raw ID or IP address), the time and whether it came from the chat or the console.

- **Leads and handoffs are only counted,** per bot, prompt version and day. The admin store keeps no form values, contact details or requests: those go to your [`onLead`](forms.md#what-onlead-receives) and [`onHandoff`](handoff.md#what-onhandoff-receives).
- **Ratings need no `onFeedback`** once there is an admin store: the 👍 and 👎 buttons show for bots that don't turn them off (`widget.feedback: false`), and each rating is recorded, with `onFeedback` called as well when you set it.
- **Transcripts are off by default.** Turn them on to review conversations in the dashboard; they are personal data, kept as long as the other records.
- **Beside the live chats,** with `admin.console.live`, two short-lived records. Who takes chats: a pseudonym of the console's session, its bots and an end time, for at most three minutes. And a mark for an hour after a chat leaves the list or its conversation is deleted, so that a late write can't bring it back. A mark holds a hash, never the conversation's ID. In an app with one of the three built-in admin stores, every deleted conversation leaves one.
- **A failed write** never fails a turn: `onError` gets `internal_error` with the error's class name, and that record is lost. The stores never log what they write.

## Privacy

- **Where it lives:** your Postgres or Upstash database. Name its host in your privacy notice, as for [your own conversation store](privacy.md#with-your-own-conversation-store).
- **What is personal data:** ratings' comments and transcripts are what visitors wrote; pseudonyms and conversation IDs link records to a visitor. Daily totals hold none. With `admin.console.live`, the list of live chats says which conversation waits for a person, and holds the name of the colleague who answers.
- **Erasure:** a visitor who starts a new conversation deletes it, and its records go with it, in the same request. A sweep does the same for idle conversations. An `owner` deletes one on request from the console ([Deletion requests](#deletion-requests)). At OpenAI, the default conversation store, [the messages themselves stay](privacy.md#what-deleting-does-at-openai). Without the console, find the person's conversations by pseudonym (`visitor`) and delete each with your conversation store's tools and `store.deleteConversation(conversationId)`.
- **Retention:** `retentionDays`, applied by your scheduled `sweep()`.
- **Who sees it:** transcripts and comments, whoever signs in to the console as a `reviewer` or above, for their bots ([Roles](#roles)); a `viewer` sees daily totals only. With `admin.console.live`, colleagues see each other's names in the console, and users who may answer also write to visitors. Treat `ADMIN_SECRET` and the `allow` list like access to your database.

See [Privacy](privacy.md#admin-store) for the list to put in your notice.

### Deletion requests

When someone asks you to delete what they wrote to a bot, an `owner` deletes the conversation from the console:

1. **Find it.** In **Conversations**, pick the bot and look for the day the person names. Open the reviews to find the one with what they wrote: with `admin.transcripts: true` every review has its text; without it, a review shows what the conversation store still holds. The list covers the last `retentionDays`; older records were already swept.
2. **Delete it.** In its review, **Delete** asks first, then deletes, in this order, the same as a visitor's own delete or a sweep:
   - its admin records: turns, ratings with their comments, and the transcript;
   - the conversation in your conversation store. With the default store, at OpenAI, this [doesn't erase its messages](privacy.md#what-deleting-does-at-openai);
   - the files the visitor attached in it.

   It can't be undone. The daily totals keep counting it: they hold no conversation, visitor or text.
3. **Delete what askdare doesn't keep.** Copies your own hooks made are yours to delete: what `onTranscript` stored, the requests `onHandoff` sent and the form values `onLead` got, wherever they went. OpenAI keeps its abuse monitoring logs of requests for up to 30 days, and your hosting provider keeps its own logs.

Who can delete:
- **Only an `owner`,** with `ADMIN_SECRET` or a role in `allow`. A user on a 0.7 `allow` list is a `developer`, who can't. Every other role gets `404`, as for an action that doesn't exist, and doesn't see the button.
- **An `owner` limited to some bots** deletes only those bots' conversations. askdare checks the bot again from the conversation's transcript and the conversation store, rather than trusting the list. A conversation neither of them names any more (no transcript, and the conversation store already deleted it) answers `404` for a scoped owner: its remaining records go with the retention, or an owner on every bot deletes them.

One person may have several conversations: delete each. For an anonymous visitor, only what they wrote identifies their conversations. Deleting every conversation of a signed-in visitor in one step needs a query by visitor that the admin store doesn't have yet.

## Security

- **Headers** on the console page and every answer: `Cache-Control: no-store`, a Content Security Policy that allows only the console's own scripts, styles, fonts and requests (`frame-ancestors 'none'`, so no site can frame it), `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin` and `X-Robots-Tag: noindex`.
- **No cookies, no browser storage:** the session token lives in the page's memory for 15 minutes. For users who may answer live chats, the page renews it up to `admin.console.live.sessionHours` after sign-in ([Sign in](#3-sign-in)).
- **No raw conversation IDs** reach the browser, the owner's included.
- **Nothing for visitors:** the widget and the React chat never load the console's code, and apps without `admin.console` never evaluate it.

## Your own admin store

The `AdminStore` interface and its types are exported from `@boldare/askdare`, and `adminStoreContract` from `@boldare/askdare/testing` runs the suite every store must pass. Read `postgresAdminStore` in `@boldare/askdare-postgres` as an example. The rules:

- **Queries and writes:** fixed queries bounded by a day range and a limit of 100, daily totals kept when they are written, idempotent writes and deletes.
- **Versions** (ADR-0039): records carry a `version`. The daily rows are keyed by it, and `AdminRange.version` filters `days`, `conversations` and `ratings` and needs a `bot`. A record or row without one, written before 0.8, reads as `default`.
- **Retention:** each record write gets `{ retentionDays, signal }` (`AdminWriteOptions`). A store that expires records on its own, as a backstop, must not expire one sooner, and keeps 400 days when it is absent. The retention warning in `askdare doctor` is core's. A store's `diagnose()` reports only its own state.
- **`costUsd`** (from 0.9): what the provider charged for a turn. Return its sum on a daily row when any turn has one, with `costUncoveredTurns`, the number of turns the sum may miss a part of (those with `costPartial`, and those that used tokens without a `costUsd`), when there are any. On a row without a sum, count only those with `costPartial`. Treat an amount below 0 or above 1,000,000 as absent before you write anything.
- **`usageByModel`** (from 0.10): each model's part of `usage` when more than one model ran in a turn. A check's model counts as a model that ran in the turn (from 0.11). Use it only when it has 2 to 8 parts, each with a model name of 1 to 200 characters and whole counts from 0, that sum to `usage` field by field. Then add each part to that model's daily row, and count the turn, its failure, its unanswered flag, its web searches and its cost only in `model`'s row, which gets zeros for tokens when no part names it. Ignore any other split, and count all of `usage` under `model`, as a store that doesn't know the field does. The conversation's summary keeps the whole `usage`.
- **A part of `usageByModel` whose counts are all 0** adds no row, unless it is `model`'s.
- **`fallbackTurns`** (from 0.10): count the turns with `fallback: true`, which moved to a fallback model, in `model`'s row, failed ones included. Set it on every row, as 0 when there were none.
- **`liveChats`** (from 0.10) is optional, and `admin.console.live` needs it: the list of live chats, who takes them and the marks ([ADR-0055](adr/0055-live-chat-from-the-console.md), decision 2).
- **`liveSettings`** (from 0.10) is optional, and `admin.console.live.settings` needs it: each bot's saved live chat settings ([ADR-0057](adr/0057-live-chat-settings-in-the-console.md)).
- `adminStoreContract` checks the rules of `liveChats` and `liveSettings` only for a store that has them.
