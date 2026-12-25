# ADR-0046: Clients in the studio: one installation for an agency's clients

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see [Settled with the maintainer](#settled-with-the-maintainer-2026-12-25)). Nothing here is built, and studio 0.1 doesn't wait for it, except for the short list in [What studio 0.1 must already do](#what-studio-01-must-already-do).
- **Date:** 2026-12-25
- **Extends:** [ADR-0040](0040-studio.md) (the studio, for one team).
- **Also extends:** [ADR-0009](0009-visitor-identity.md) (an identity secret per bot), [ADR-0024](0024-conversation-store.md) and [ADR-0032](0032-admin-store.md) (`sweep()` for named bots), [ADR-0034](0034-console-roles.md) (roles in a client's space), [ADR-0047](0047-native-adapters-and-state.md), decision 5 (what the provider resolver is told). Their texts stay as they are.
- **Related:** [ADR-0004](0004-threat-model.md), [ADR-0006](0006-support-matrix-and-versioning.md), [ADR-0039](0039-prompt-versions.md), [ADR-0044](0044-live-chat.md).
- **Evidence:** s12's [audit](../../spikes/s12-studio/AUDIT.md) (risks R1–R17) and [findings](../../spikes/s12-studio/FINDINGS.md), and core's code as 0.9.0 ships it. "Shown" means s12 ran it. "Checked" means a throwaway script ran it for this ADR, on Postgres 17 in Docker on 2026-12-25. The rest follows from the code or the docs, and nobody ran it.

## Context

ADR-0040 gives one team a studio. An agency, or a company that sells a service to other companies, wants one installation for many clients, each with its own people, bots, budget, keys and bill.

The maintainer decided the direction on 2026-12-04:
- clients exist only in the studio, and core never learns about them;
- one shared database, with a `tenant_id` and Row Level Security;
- each client's own keys, kept with envelope encryption and handed to core by a resolver;
- users, roles and configuration managed in the studio, within a client's space.

s12 then showed where that isn't enough. Most of it holds, since almost everything in core is kept per bot. Four things are not: the secret that signs visitors in, a budget for several bots, the provider's key, and the tables conversations live in.

Reading the code for this ADR added five more points, which the sections below settle:
- **Names in code's registry are shared.** A client could pick another client's knowledge by its name.
- **`allow` gives a person one role.** "Owner at one client, viewer at another" can't be said.
- **A visitor's pseudonym ignores the bot.** User `42` of two clients is the same person to the admin records and to the model provider.
- **The provider resolver of 0.10 is told the bot, not the revision.** It can't tell a draft from what is live.
- **Neither store can delete by bot.** Nothing in core can erase one client's conversations.

**Words used here.** The *agency* runs the installation. A *client* is one of its customers. A *space* is what belongs to one client, or to the agency itself. An agency can be any company with several customers or brands.

## The answers in short

| # | Question | Recommended |
|---|---|---|
| 1 | [Data model](#1-the-data-model) | `tenant_id` on the studio's tables, checked by the database. Core's tables get none. Two database roles |
| 2 | [Keys](#2-keys) | One data key per secret, wrapped by a master key from the environment. Nobody can read a key back. No silent use of the agency's key |
| 3 | [Embed origins](#3-embed-origins) | Within code's list. Code may instead let the agency's `owner` keep the list |
| 4 | [Shared budget](#4-a-shared-budget) | In core: the bot source names it, and core reserves against it |
| 5 | [Roles](#5-roles) | ADR-0034's four, no `editor`. A person belongs to one client, or to the agency |
| 6 | [Cost and usage](#6-cost-and-usage) | A monthly CSV from the admin store's daily rows. Not an invoice |
| 7 | [Templates](#7-templates) | A copy, with no link back. Never a key, an origin or a person |
| 8 | [White-label](#8-white-label) | In 0.3. Six constraints for the data model now |
| 9 | [Public surface](#9-public-surface) | Five additions to core, each useful without the studio |
| 10 | [Identity](#10-identity) | A secret per client, and one of its own for the console |
| 11 | [Live chat](#11-live-chat) | The agency's workspace, a channel per client. A client's own workspace later |
| 12 | [Deleting](#12-deleting-a-bot-or-a-client) | Off, then conversations and records, then the bot. The ID stays taken |

## Decision

### What an app writes

```ts
const app = studio({
  store: postgresStudioStore(),
  models: { /* what clients may pick from, by name */ },
  providers: {
    openai: (apiKey) => openai({ apiKey }),
    anthropic: (apiKey) => anthropic({ apiKey }),
  },
  clients: { maxDailyTokens: 5_000_000, origins: ['https://www.acme.example'] },
});

export const { GET, POST, DELETE } = createChatHandler({
  bots: [app.bots()],
  conversations: postgresConversations(),
  provider: app.provider,
  identitySecret: app.identitySecret,
  admin: {
    store: postgresAdminStore(),
    console: { allow: app.allow }, // signs in with ADMIN_IDENTITY_SECRET
  },
});
```

Names are drafts. **Without `clients`, the studio is ADR-0040's:** one space, no master key, nothing of what follows.

### 1. The data model

**Recommended: every table of the studio carries `tenant_id`, and the database checks it. Core's tables stay as they are.**

| Table | Holds | Read | Written |
|---|---|---|---|
| `clients` | Name, slug, state, the most bots it may have | The client, the agency | The agency |
| `client_limits` | Shared budget, suspended or not, a settings version | **Everyone:** the list of live bots needs it | The agency |
| `client_origins` | Origins the client may use | The client, the agency | The agency |
| `bots` | ID, client, when it was deleted | The client | The client |
| `drafts`, `revisions` | Configuration | The client | The client. A revision is never changed |
| `live` | Which revision is live, and whether the bot is off | **Everyone:** core asks for it before it knows a client | The client |
| `members`, `invitations` | The client's people | The client, and a person their own row | The client |
| `staff`, `staff_clients` | The agency's people, and which clients each may see | The agency, and a person their own row | The agency |
| `secrets` | Provider keys and identity secrets, encrypted | The client | The client |
| `log`, `log_details` | Who did what, and the values changed | The client, the agency | Added only |
| `templates`, `branding` | Section 7 and 8 | The agency, and clients a template is shared with | The agency |

- **A space is a row, the agency's included.** `tenant_id` is a random ID, never the slug. The agency's own bots live in the agency's space. Tables only the agency writes also carry its `tenant_id`, so a client's transaction can't raise its own budget, even through a bug in the studio.
- **Only `live` and `client_limits` are read across clients.** They hold no names, people or configuration.
- **Bot IDs are `<slug>--<name>`,** such as `acme--support`.
  - `--` is refused inside both halves, neither half starts or ends with a dash, and the whole is at most 48 characters. The agency's own bots have no prefix.
  - The prefix only keeps two clients from wanting the same ID. **Nothing reads the client out of it:** that is what `tenant_id` is for.
  - Visitors see the slug in the page's source. A client that mustn't be named there gets a neutral one.
  - A slug, like a bot ID, never changes and is never used again (R4). A bot never moves to another client; it is copied.
- **The database enforces it (R3).** Shown by s12, and needed together:
  - `set_config('app.tenant_id', …, true)` inside a transaction. With `false` the value stays on the connection for the next request. Without a value, no row matches (checked). After the transaction the setting is an empty string, so an empty `tenant_id` is refused;
  - foreign keys on `(bot_id, tenant_id)`, since a plain one is checked past the policies;
  - a write policy on every table, `live` and `client_limits` included;
  - `FORCE ROW LEVEL SECURITY`.
- **The space comes from the person's row,** never from the request. At sign-in the studio sets the verified `sub`, and a policy shows that person's row only, without letting them change it (checked).
- **Staff who work for several clients** get one transaction per client. There is no setting that means "all clients", because a bug could turn it on.

**Two database roles.**
- **The owner** runs migrations, from the command line or a deploy step, with its own connection string. The app never has it.
- **The app's role** reads and writes rows and owns nothing. At startup the studio refuses a role that is a superuser, has `BYPASSRLS`, owns the tables or belongs to the role that does.
- **Adding a foreign key to existing rows** fails for a forced owner, which sees no rows (shown). So such a migration lifts `FORCE` on both tables, adds the key and sets `FORCE` again, in one transaction (checked). The tables are locked meanwhile, so nobody sees the gap.
- **A host that gives out one powerful role** still lets you create a second one. The docs carry the SQL.

**Core's tables get no `tenant_id` (R2).** Conversations and admin records are kept apart by core's own checks: grants sealed for one bot, and the console's scope (ADR-0034). What we do instead:
- **Say it plainly in the docs:** the database separates clients' configuration, people, keys and log. It doesn't separate their conversations.
- **The app's studio role gets no rights on core's tables,** and core's role none on the studio's. An injection in one doesn't reach the other.
- **A test signs in as each client and runs every console action against another client's bot.** An action added later without a scope fails it.
- **A client that needs more gets a deployment and a database of its own.** That works today and separates everything.

**Rejected:**
- **`tenant_id` in core's tables:** core would learn about clients, every store would have to carry it, and a visitor's request would need a lookup before each query.
- **Policies on core's tables that look the client up by bot:** core sets no client on its connections, so they would block every visitor.
- **A schema or database per client:** migrations and connections grow with every client. It is the separate deployment, only harder to run.
- **A role with `BYPASSRLS` for migrations:** many hosts can't grant it.
- **`acme/support`:** core refuses the slash, and routes, theme addresses and CSS rely on that (shown).

### 2. Keys

**Recommended: envelope encryption, and a key that can be replaced but never read.**

- **The scheme.** Each secret has its own random 256-bit data key, and AES-256-GCM encrypts the secret with it. The master key, `STUDIO_MASTER_KEY` (32 random bytes), encrypts the data key. Both steps bind the client, the row's ID, its purpose and provider, so a row copied to another client doesn't open.
- **Rotating the master key:** set the new one, keep the old in `STUDIO_MASTER_KEY_PREVIOUS`, run the studio's `rekey` command, remove the old one. Only data keys are encrypted again. The command can be stopped and run again, and `doctor` says how many rows still need the old key.
- **A leaked master key** is a different case: rotating doesn't help whoever already copied the table. Every client then replaces its keys at the provider. **A lost one** means every client enters its keys again, so it is backed up, and not beside the database.
- **Nobody reads a key back:** not the client, not the agency. The console shows the provider, the last four characters, who saved it, when, and the last check.
- **Who replaces it:** the client's `owner` or the agency's. The new key is checked with the provider first. Only then does it take over, and the old row is erased.
- **The log** records that a key was added, replaced or removed, the provider, the last four characters, by whom, and the check's result. Never the key or a hash of it.
- **Addresses are never typed.** A provider is a function in code that takes a key, so nobody can point a key at another server.

**Which key a bot uses.** A revision names the provider and the model together, since model IDs differ between providers (ADR-0047). The key isn't in the revision, so a rollback never brings an old key back.
- **Per client and provider,** with an optional key for one bot.
- **Or the agency's key,** when the agency chose that for this client and provider. **Never as a fallback:** a client without a key gets `bot_unavailable`. Otherwise a deleted key would quietly send that client's conversations, and the bill, to the agency's account. ADR-0047 has the same rule.
- **The studio keeps a decrypted key in memory** and looks for a change at most every 30 seconds. It returns the same handle while the key is the same.
- **0.10's resolver must also be told the revision.** ADR-0047 passes `{ botId }`. A draft in the playground, an eval of a named revision, or an instance still on the previous revision may need another provider than the live one. Recommended: `{ botId, revision }`, with `revision` set only for a bot from a source. No bot has a revision before ADR-0040's p1, so p1 adds the field to 0.10's resolver. A new field in its argument breaks no app.

**Conversations.** s12 asked for a conversation store per client when OpenAI keeps the conversations. ADR-0047 has settled it since: with a resolver, `openaiConversations()` is refused, and attachments need a file store. So all clients share the app's own store.

**What still runs on the agency's account,** and the docs must say so: the embedder behind a knowledge index, and voice or moderation where `services` names the agency's provider.

**`doctor` checks:** the master key is there, strong and different from every other secret; every secret opens; each client's key works, through the provider's own check; no client is without a key. It can run for one client (R17).

**Rejected:**
- **One key for all rows, without data keys:** rotating it would decrypt every client's key.
- **A cloud key service from the start:** it ties the package to a vendor. Each row names its master key, so one can be added later.
- **A resolver written by each app, with keys in the environment:** this stays possible, but adding a client would need a deploy.
- **Showing a key to its owner:** a stolen session would then leak it.

### 3. Embed origins

**Recommended: the client's `owner` picks origins for a bot from the client's list, and the client's list stays within what code allows.** Code says so in one of two ways:
- **`clients.origins: [...]`, the default:** every origin is in code, and the agency's `owner` gives each client its part of that list. A client sees only its own. A new client's site needs a deploy.
- **`clients.origins: 'agency'`:** the agency's unscoped `owner` types each client's origins in the console. Code has decided who may, instead of which.

A client never adds an origin by itself, in either mode.

- **Exact `https` origins only,** as core has them today: no wildcard, no path, at most 50 per bot.
- **A bot's origins are what its revision and the client's current list have in common.** So an origin taken off the list stays off after a rollback. A dropped origin is no error and never takes the bot down.
- **It applies within 30 seconds,** for pages opened from then on. `client_limits` has a settings version, which the studio makes part of the `revision` the port sees. A revision's name for reports (ADR-0039) doesn't change.

**The threat** (T56): someone adds a site they don't own. That site could then show the client's bot, in its own frame, and spend the client's budget. It reaches no data and no other client. An origin is a browser's word, not proof of who is asking (ADR-0004).

**Rejected:**
- **Any `https` origin, added by the client:** convenient, and it lets a stolen account put the bot on a phishing page.
- **Proof of ownership through DNS or a file:** more to build and to support than the threat is worth, once the agency approves. It can come later.

### 4. A shared budget

**Recommended: in core.** An entry of the bot source may name a budget, and core reserves against it in the same step as the bot's own:

```ts
interface BotSourceEntry {
  // id, revision and off, from ADR-0040
  readonly budget?: { readonly key: string; readonly dailyTokens: number };
}
```

- **Why core:** a turn reserves its tokens before the model is called. If the studio checked beside that, two bots could spend the same rest at once. In s12's prototype, two bots of one client stopped together, and another client's bot went on (shown).
- **Core learns nothing about clients.** It sees a key several bots share. A team with three bots and one budget can use it too.
- **When it runs out,** the client's bots answer as with their own budget used up, and `onError` hears once a day.
- **Who sets what:** the agency's `owner` sets the client's budget, within code's `clients.maxDailyTokens`. The client's `owner` sets each bot's, which may add up to more: the shared one still holds.
- **Every client has one.** A new client gets a default from code.
- **It counts tokens per UTC day,** as every budget does. It isn't money and isn't monthly.
- **`doctor` fails** when there are clients but no shared rate-limit store, since each instance would then count for itself. It warns when `globalDailyTokens` is below the largest client's budget: one client could stop all the others.

**Rejected:** a check in the studio (above); splitting the client's budget among its bots, which strands what a quiet bot doesn't use; a list of budgets per bot, until someone needs a second level.

### 5. Roles

**Recommended: ADR-0034's four roles, in a space. No `editor`.**

| Who | May |
|---|---|
| **A client's** `viewer`, `reviewer`, `developer` | What ADR-0034 and ADR-0040 give the role, for the client's bots only |
| **A client's** `owner` | Also publish, invite and remove the client's people, replace its keys and identity secret, set its bots' budgets, and create bots up to the client's maximum |
| **The agency's** people, for some clients | One role, for the bots of those clients |
| **The agency's** people, for all clients | The same, for every bot, code's included |
| **The agency's unscoped** `owner` | Also create, suspend and delete clients, set their budgets and origins, choose whose key they use, and manage templates and staff |

- **A person belongs to one client, or to the agency.** Core's `allow` gives one role per person, so two roles in two clients can't be expressed. It also keeps a client's `owner` from changing what someone may do elsewhere. Someone who works for several clients is the agency's, managed by the agency.
- **Inviting someone who belongs to another client** fails with an answer that doesn't say why. The agency's log has the reason.
- **Invitations** end after 7 days and work once. One sent to an email is claimed only through an address the app's sign-in has verified: otherwise anyone could register the invited address and get in. The docs say so where the token is signed.
- **The bots of a space are read on each request (R13),** deleted ones included while their records last. A new bot signs nobody out, and the session token stays small (shown).
- **The last `owner` of a client** can't leave or step down. The agency can still remove them.
- **The agency's `reviewer` and above can read clients' conversations.** They run the database, so hiding it would be for show. The agency's contracts with its clients must cover it.

**Rejected:**
- **`editor`,** someone who writes but may not run the playground: nobody has asked, and it can be added later without changing stored data (s12).
- **A role of its own for the agency,** above `owner`: "unscoped" already says it (ADR-0034, settled question 8).
- **Several roles per person:** `allow` would return a list, and every check in the console would ask "in which role?". The table could hold it later.

**Names from code's registry need a client too.** Tools, knowledge, handoff transports and models are registered once for the app. A client that sees all names learns who the other clients are. Worse, it could pick another client's knowledge and have its bot read it out.
- An entry may say `clients: 'all'` or list slugs. **Without it, only the agency's own bots may use it.**
- The studio checks this when a draft is saved, when it is published, and when a bot loads.

### 6. Cost and usage

**Recommended: a CSV per month, for one client or all, from `AdminStore.days()`.** It already has a row per day, bot, prompt version and model. The studio adds which client a bot belongs to.

- **Columns:** month, client, bot, model, turns, input, cached, cache write and output tokens, web searches, cost in USD, how the cost is known, and whose key was used.
- **Whose key** comes from the studio's log, since the daily rows don't say. A month in which it changed says "both".
- **How the cost is known:** `charged` when the provider reported it, `estimated` from the app's `prices`, `partial` when some turns are missing from it, or `unknown`. An unknown cost is never written as 0.
- **Deleted bots stay in,** since their ID keeps its client. Daily rows are kept for 400 days, whatever `admin.retentionDays` says, and hold no conversation or visitor.
- **Playground turns** are a column of their own.
- **What isn't in it:** voice, moderation, embeddings, `doctor` and eval runs. The admin store doesn't record them. The export says so in its first lines, so nobody bills from it as if it were complete.
- **It isn't an invoice.** Margin, tax, currency and rounding stay in the agency's own system. The provider's bill is the truth for what the agency pays.
- **Days are UTC,** so a month's edges differ from a local bill by a few hours.
- **Names that start with `=`, `+`, `-` or `@`** are escaped, or a client's bot name could run as a formula in the agency's spreadsheet.
- **Clients see their own costs,** as any `viewer` does today. Hiding only the amount wouldn't hide it: tokens and the model give it away.

**Rejected:** a usage table in the studio, a second count that would differ from the first; `onUsage` as the source, which each app already uses its own way and which has no history; billing through a payment service, which is another product.

### 7. Templates

**Recommended: a template is a copy of one revision, kept by the agency.** Creating a bot from it fills the new bot's draft. From then on they have nothing to do with each other.

- **May hold** what a revision holds (ADR-0040, decision 3): instructions, texts, greeting, theme, starters, forms, limits, the model, and the names of tools and knowledge.
- **Never holds** a key, an identity secret, a budget of the client, an origin, a privacy link, a person, or the place handoffs go. The new draft lists these as open, and it can't be published until the ones it needs are set.
- **Names are checked against the client** (section 5). One it may not use is left out, and the draft says so.
- **The agency makes them,** and marks the ones clients may use.
- **No placeholders** such as `{{company}}`, as ADR-0040 decided for instructions. The person who creates the bot edits the text.

**Rejected:** linked templates, where a change reaches every bot made from one. One edit would then change many clients' bots, with no draft and nobody at the client publishing it.

### 8. White-label

It stays in 0.3. **What the data model has to allow now:**
1. **Branding belongs to a space.** The agency's row is the default, and a client's may replace it later.
2. **Colors are values, not CSS,** checked for contrast. No typed CSS, for the same reason as `widget.css` (R15).
3. **A logo is a PNG or WebP of at most 100 KB,** kept in the database and served by the console. No SVG (ADR-0004) and no remote address, which would tell another server who signs in.
4. **A domain belongs to one space, once.** It may choose the look of the sign-in page and never what someone may do: access comes from the person's row.
5. **The studio's own screens and texts take the product's name from one place,** so another can replace it.
6. **"Embed domain" isn't "embed origin".** An origin is a client's site that may show the bot (section 3, in 0.2). An embed domain is the address the widget loads from, such as `chat.acme.example` (0.3). DNS and certificates stay with the host.

**Rejected:** building it in 0.2. No client is kept apart any better by a logo.

### 9. Public surface

Each addition to core is worth having without the studio, and none names a client:

| Where | Addition | When |
|---|---|---|
| `createChatHandler` | `identitySecret` also takes a function | Before 0.2 |
| `createChatHandler` | `admin.console.identitySecret`, or `ADMIN_IDENTITY_SECRET` | Before 0.2 |
| `BotSourceEntry` | `budget` | Before 0.2 |
| The provider resolver (ADR-0047) | `revision` beside `botId` | With p1 |
| `sweep()` and the two stores | A `bots` filter | Before 0.2 |

From **`@boldare/askdare-studio`:** `studio`, `postgresStudioStore`, `memoryStudioStore`, their option types and the `StudioStore` port. From its `./testing`: the store's contract suite, with the two-client cases. The object `studio()` returns gains `provider` and `identitySecret` beside ADR-0040's `bots()` and `allow`. The commands are `migrate` and `rekey`. Tables, the cipher and the policies stay internal.

`BotSourceEntry` and the function form of `allow` come with [p1](../../tasks/studio-p1-bot-source.md) and [p2](../../tasks/studio-p2-console-access.md), which can be built as their briefs say. `budget` is an optional field added afterwards.

**Rejected:** a `tenant` anywhere in core's API; one `resolve(botId)` that returns the key, the secret and the budget together, since each is asked at another moment and an app may need only one.

### 10. Identity

Today one `IDENTITY_SECRET` signs visitors of every bot and sign-ins to the console. Whoever holds it can become the console's owner (R1, shown).

**Recommended:**

```ts
identitySecret?: string | ((context: { readonly botId: string }) => readonly string[] | Promise<readonly string[]>);
```

- **The function returns the secrets accepted for that bot,** newest first, at most two, so one can be replaced without signing anyone out. An empty list means identity is off for the bot. The bot comes from the route, so a token signed by one client never opens another's bot.
- **The studio makes the secret,** 32 random bytes, and shows it once. A client can't choose a weak one or reuse another's. It is stored as section 2 describes. The old one ends when the `owner` says so, or after 7 days.
- **When the function fails,** a request with an identity token gets `bot_unavailable`. It never goes on as an anonymous visitor. The studio keeps the last good secret in memory, so a database outage doesn't sign people out.
- **The console gets a secret of its own.** With `identitySecret` as a function, console sign-ins need `ADMIN_IDENTITY_SECRET`, and without it only `ADMIN_SECRET` works. With a string, everything stays as today. The agency's backend holds the console's secret, and no client ever does.
- **Conversations stay with their user when a secret changes.** Today the link between a user and a conversation is an HMAC with `IDENTITY_SECRET`, so replacing it loses them. With the function form the link is made from `CHAT_SECRET`, and checked against the previous one too. An app that moves from a string to a function loses its signed-in visitors' open conversations once, and the docs say so.
- **The visitor's pseudonym includes the bot** in the function form. Today it is made from the user's ID alone, so two clients' users with the ID `42` look like one person in the admin records and to the model provider, where one could get the other blocked.
- **`CHAT_SECRET` stays one for the app.** It never leaves the server, and its grants name their bot.

**Rejected:**
- **The secret in the bot's definition:** a revision never changes, so replacing a secret would need a publish, and a rollback would bring the old one back.
- **Secrets made from one master secret and the client's ID:** replacing one client's would need an exception, and a leaked master would open all.
- **Public keys (RS256, EdDSA):** the better answer when signer and checker are different companies, as here, since the agency would store nothing secret. It asks more of every client's backend, and ADR-0009 leaves room for it. Worth its own decision when a client asks.

### 11. Live chat

**Recommended for 0.2: clients share the agency's live channel, with a Slack channel per client.** This works today. `slackLiveChannel({ channel })` takes a function of the bot's ID.

- **The function must fail for a bot it doesn't know, never return a default.** Otherwise a new client's visitors end up in another client's channel. The handoff then fails visibly. The same goes for `onHandoff` and `onLead`, which get the bot's ID.
- **Live chat is off for a client until the agency turns it on,** once its channel exists.
- **A client's own team** answers as a guest in that Slack channel. Whoever can write there speaks to visitors as the team, and the add-on advises against channels shared between organizations.
- **Clients who can't be in the agency's workspace** use the one-way handoff: email, a webhook, or a ticket.

**Later, in core and with its own decision:** several live channels per app, each with its own secrets, with a bot naming one. The route already has the channel's name in it (`/handoff/<name>`), so nothing has to move.

**Rejected:** a channel written by the app that splits clients between workspaces. One name means one route and one place that checks signatures, so it would try each client's signing secret in turn.

### 12. Deleting a bot or a client

**A bot,** in this order:
1. **Off.** Visitors get `bot_unavailable`, but can still delete their own conversation (R11; p1 builds it).
2. **Wait** for the 30-second list and for turns in progress.
3. **Delete its conversations, their files and its admin records,** or let them expire. The agency or the client's `owner` chooses, and the bot stays off until the last one is gone.
4. **Delete its drafts and revisions.** The ID stays taken, with its client.

Step 3 needs core. `sweep()` deletes what is idle across all bots, and neither store can find a bot's conversations. **Recommended:** `sweep({ bots: ['acme--support'], idleDays: 0 })`, an optional filter in both stores with a contract test and an index.

**A client:**
1. **Suspended:** every bot off, in one write. It can be undone. The client's people can still sign in, read and export.
2. **A wait of 7 days** by default, which the agency may set from 0 to 30.
3. **Its provider keys are erased,** since nothing calls a model any more. The client should also revoke them at the provider.
4. **Each bot,** as above.
5. **Its identity secrets, people and invitations.** Not earlier: a signed-in visitor needs the secret to delete their own conversation.
6. **The client's row** keeps the ID, the slug and the date.

**What stays:**
- **The log:** who, when, what kind of change, to which bot. The changed values sit in `log_details` and go with the client. The app's database role can add to the log but not change it, and can delete only entries older than 400 days (checked).
- **Daily usage rows,** up to 400 days, for the last bill.
- **Database backups,** until they expire. Keys in them can't be read without the master key.
- **What already left askdare:** Slack threads, tickets, leads, emails, and what the model provider keeps. The console lists these before the last confirmation.

**Rejected:** deleting everything at once with a cascade, since one wrong click would be final and files and admin records aren't reachable by foreign keys; deleting the bot first, which leaves visitors without a way to delete their data (shown).

## What studio 0.1 must already do

Cheap now, and a migration of live data later:
- `tenant_id` is a random ID, and the one space is the agency's own row;
- a bot ID with `--` is refused, so none can look like a client's;
- the two database roles, composite foreign keys, write policies, `FORCE` and the startup check (ADR-0040, decision 8);
- `live` is a table of its own, without configuration;
- deleted bots leave their row;
- users are the agency's `staff`, not members of a client;
- the `revision` the port sees and the revision's name in reports are two values.

## Order of work

After ADR-0040's p1, p2 and studio 0.1. S, M and L are relative sizes.

| # | Task | Where | Size | After |
|---|---|---|---|---|
| 1 | `revision` for the provider resolver | Core, with p1 | S | 0.10's resolver |
| 2 | Identity secret per bot, the console's own, the pseudonym | Core | M | p2 |
| 3 | A shared budget | Core | S | p1 |
| 4 | `sweep()` for named bots | Core and the store add-ons | M | — |
| 5 | Clients, members, staff, invitations, registry names per client | Studio | L | 0.1, 2, 3 |
| 6 | Secrets, `rekey`, `doctor` | Studio | M | 5; provider keys also after 1 and 0.10 |
| 7 | Origins, templates | Studio | M | 5 |
| 8 | The usage export | Studio | S | 5 |
| 9 | Suspending and deleting | Studio | M | 4, 5, 6 |

Tasks 2 and 3 change hot files, so they never run side by side or beside p1 and p2. The maintainer runs `/security-review` on 2, 3, 5, 6 and 9.

**0.2 doesn't have to wait for 0.10.** Until the resolver ships, all clients run on the agency's key, and own keys follow.

## Consequences

- **An agency runs one installation,** and adding a client is work in the console rather than a deploy, if its origins are the agency's to keep.
- **Until 0.2 ships, the answer for clients is one deployment each.** It stays the answer for a client that needs its conversations apart in the database.
- **Core gets five small additions and no idea of a client.** An app in code with several customers gains from the same ones.
- **The agency takes on more:** a master key it can't lose, people of other companies in its console, and contracts that say it can read their conversations.
- **A studio with clients needs Postgres and a shared rate-limit store.**
- **The threat model gains four cases,** T54 to T57.

## Alternatives considered

Each section lists its own. For the whole:
- **One deployment per client, and no clients in the studio.** The strongest separation, and nothing to build. Every update, key and price is then done once per client. It stays the recommendation for clients with strict requirements.
- **Clients in core.** Every app would carry an idea most don't need, and ADR-0003's promise of two variables would be gone.
- **A workspace product hosted by us.** Rejected in ADR-0016 and ADR-0040.

## Settled with the maintainer (2026-12-25)

| # | Decision | Settled | The other choice |
|---|---|---|---|
| 1 | Conversations aren't separated by the database, only by core's own checks | Accept it and say so in the docs | Core's tables get a `tenant_id`, against the decision of 2026-12-04 |
| 2 | Bot IDs are `acme--support`, instead of `acme/support` | Yes | Core's routes, themes and CSS change to allow a slash |
| 3 | Clients' own provider keys and embed origins come in 0.2, not in 0.3 as the roadmap has it | Yes. Without a list per client, each one sees every origin in code, and identity secrets need the same encryption anyway | 0.2 ships with the agency's key only, and origins in code |
| 4 | Code may let the agency's `owner` keep clients' origins | Yes, as an option. Off by default | Every new client site needs a deploy |
| 5 | A person belongs to one client or to the agency | Yes | `allow` returns several roles, and p2 changes before it is built |
| 6 | Core's five additions (section 9) | Yes. `revision` comes with ADR-0040's p1: before it no bot has a revision, and adding the field later breaks nobody | Drafts can't use another provider than the live bot |
| 7 | In 0.2 clients share the agency's Slack workspace | Yes | Several live channels per app come first, as a core task |
| 8 | Clients see what their bots cost | Yes, as every `viewer` does | An option to hide it, which tokens would still give away |
| 9 | A deleted client waits 7 days | Yes, from 0 to 30 | Deleting is final at once |

## Not verified

- **The encryption, `rekey`, the identity function and deleting by bot** are designs. s12 showed the budget, the policies and the per-request scope. For this ADR only the database points marked "checked" were run, on a few rows with no traffic.
- **A connection pooler** such as PgBouncer. A setting that lasts for one transaction should suit its transaction mode.
- **Legal questions,** such as what an agency's contract with a client has to say, need a lawyer.
