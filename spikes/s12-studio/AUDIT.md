# Audit s12: what assumes bots are fixed code

- **Brief:** `tasks/studio-s12-audit-and-spike.md` (deleted by the branch that finishes it; see git history). Feeds [ADR-0040](../../docs/adr/0040-studio.md) and the studio's x1, [ADR-0046](../../docs/adr/0046-studio-clients.md). What the prototype measured is in [FINDINGS.md](FINDINGS.md).
- **Date:** 2026-12-24.
- **Read:** `main` (`451c2668`), `release/0.9` with the branches `feat/ai-marking`, `feat/openrouter-profile` and `fix/live-chat-hardening`. The last one gained a commit after the merge the prototype stands on; that commit isn't covered by the prototype.
- **Evidence:** "shown" means the prototype ran it. "Read" means it follows from the code and nobody ran it.

## Risks, ranked

**High** means it breaks isolation or loses control of a bot, so it must be settled before the feature it names. **Medium** means it breaks a promise of ADR-0040. **Low** is work to remember.

| # | Risk | Rank | Evidence | Settle before |
|---|---|---|---|---|
| R1 | **One `IDENTITY_SECRET` per app signs visitors of every bot and console sign-ins.** A client's backend that signs its own visitors in can also sign in as another client's visitor, and to the console as any allowed `sub`, the owner included. | High | Shown | Any client gets the secret |
| R2 | **Row Level Security covers the studio's tables only.** Conversations and admin records have a `bot` and no tenant, so application code alone keeps them apart. | High | Read | Clients (0.2) |
| R3 | **Policies on `tenant_id` alone don't stop one client from taking another's bot down.** Foreign keys are checked past the policies, and the list of live bots is read across clients. | High | Shown, with the fix | Studio 0.1's schema |
| R4 | **A deleted ID that is used again inherits everything:** conversations, counters and records. | High | Shown | Studio 0.1's schema |
| R5 | **`allow` is read once per instance.** Access managed in a database needs a function asked on every request. | High | Shown, with the fix | Studio 0.1 |
| R6 | **A typo or a stolen session can publish a bot that no longer loads,** or loads with settings code never meant to offer. | High | Shown, with the fix | The port |
| R7 | **A client is more than a group of bots:** a shared budget, a provider key, an identity secret and a live channel exist per app or per bot, not per client. | Medium | Shown for the budget, read for the rest | Clients (0.2) |
| R8 | **`acme/support` isn't a valid bot ID.** | Medium | Shown | x1 |
| R9 | **A conversation keeps its instructions across a publish, and nothing else.** The model, limits and tools change under it, and the instructions go too after ten more publishes. | Medium | Shown | Accepting ADR-0040 |
| R10 | **An off switch in the database is slow to reach the launcher:** up to 30 seconds for the bot, up to a day for the cached loader. | Medium | Cache header shown, delay read | Studio 0.1 |
| R11 | **A visitor can't delete a conversation once its bot is deleted,** and its admin records stay. | Medium | Shown | Studio 0.1 |
| R12 | **Unknown bot IDs reach the source.** Anyone could turn a loop over random IDs into database load. | Medium | Shown, with the fix | The port |
| R13 | **Scoped sessions carry the list of bots,** so a new bot signs its client's people out, and the token grows by about 37 bytes per bot. | Medium | Shown, with the fix | Clients (0.2) |
| R14 | **Synchronous helpers:** `getChatConfig`, `getEmbedConfig`, `embedPageHeaders`, and `embedPath` in `proxy.ts`. | Medium | Read | The port |
| R15 | **Raw `widget.css` typed in the console** restyles the page around an inline chat. | Medium | Read | Kept in code |
| R16 | **Turning live chat off mid-chat** strands the chat until an event arrives. | Low | Read | Studio 0.1 |
| R17 | **`doctor` runs every bot in turn,** once per app. | Low | Read | Clients (0.2) |

## 1. Where bots are fixed code

| Place | What it assumes | What a bot from a database needs |
|---|---|---|
| `create-chat-handler.ts`, startup | At least one bot, no duplicate IDs. Provider, hosted tools, file sizes and compaction are checked once for the array. | One check function per bot, run as each revision loads. The prototype does this; the messages stay the same. |
| `server/handler.ts`, startup | `embedPath` outside `basePath`. A handoff, live chat or form needs its hook. | The same function. |
| `server/handler.ts`, `bots` map | A synchronous lookup in 6 POST and 4 GET paths. | An asynchronous one. All its callers were already asynchronous or could become so. |
| `loaders` and `filesOf` maps | Keyed by bot ID, kept for the life of the process. | Keyed by the bot object, so a new revision isn't served the old loader. |
| `getChatConfig`, `getEmbedConfig`, `embedPageHeaders` | Synchronous, with the array in hand. In `next.config` the headers are fixed at build. | Asynchronous variants. Until then a stored bot uses the iframe the handler serves. |
| `site/proxy.ts` and `embedPath` (ADR-0018) | The page's address is known at build. | `embedPath` stays code only: the page behind it is code too. |
| Console | `config.bots` in the bots list, the scope check, the review's markers. `allow` read once. | The list from the source, and `allow` as a function (R5). |
| `doctor` | Every bot in turn; one run at a time. | The list from the source, and later a run for named bots (R17). |
| `askdare eval` | Looks a bot up by ID; its fingerprint reads the bot. | The asynchronous lookup. A draft needs a way to be named (section 7). |
| Limits | Counters keyed by bot ID; limits read from the bot on each turn. | Nothing: they keep counting across revisions. A changed limit applies to the next turn. |
| Loader (`widget.js`) | Cached 5 minutes, then served stale for up to a day while it refreshes. | A decision on that day (R10). |
| Live chat (0.9) | The list of live bots is computed once at startup. | Asked per event. |
| `defineBot`'s schema | Written by a developer: unknown top-level keys are ignored. | The source refuses unknown keys, and builds the definition key by key (R6). |

## 2. Each `BotDefinition` field

**Data** can live in the database. **By name** means code registers it and the database picks it. **Code** never leaves code.

| Field | Where | Note |
|---|---|---|
| `id` | Data | Never changes and is never used again (R4) |
| `instructions` | Data | Strings per language; code turns them into the function core takes |
| `version`, `versions`, `experiment` | Data, set by publishing | Not typed by people |
| `model` and its settings | By name | From a list in code; the settings are data within it |
| `limits` | Data within ceilings | Ceilings in code |
| `pageContext` | Data | |
| `attachments` | Data within ceilings | |
| `webSearch` | Data within ceilings | It spends money, so code can forbid it |
| `voice` | By name for the model, data for `maxSeconds` | |
| `tools` | By name | No URL, header or MCP address in the console |
| `knowledge` | By name | |
| `forms` | Data | Fields and texts only; needs `onLead` in code |
| `handoff`: on, button, texts, limits, `live` | Data | The transport is code |
| `handoff.content` | Data within a ceiling | `transcript` sends more of the visitor's words out |
| `handoff.available` | By name | A function |
| `moderation` | By name for the model | Turning it off is code's choice |
| `onInput`, `onOutput` | Code | Functions |
| `security.allowedOrigins` | Data within code's list | See R1's neighbor in section 5 |
| `security.humanVerifier` | By name | Holds a secret. Turnstile also ties its key to hostnames |
| `transparency` (0.9) | Code | Compliance (ADR-0045), not a matter of taste |
| `embedPath` | Code | |
| `widget.css` | Code | R15 |
| `widget.disclosure.privacyUrl` | Data within code's origins | A link visitors trust |
| `widget.disclosure: false` | Code | For the same reason as `transparency` |
| Other `widget` texts, `starters`, `avatar`, `locale`, `feedback`, `replies`, launcher texts | Data | |
| `widget.theme`, `themes` (0.9), `colorScheme` | Data | Contrast warnings only appear in development, so the studio must show them |

ADR-0040's table agrees, with three changes: allowed origins move from "code only" to "within code's list", as x1 needs, and the two transparency switches and `widget.css` are named as code only.

## 3. State keyed by bot

| State | New revision | Deleted bot | Recreated with the same ID |
|---|---|---|---|
| **Turn in progress** | Finishes on the revision it started with (shown) | Finishes | |
| **Session and resume grants** (sealed for the bot ID) | Stay valid | Refused as `not_found` (shown) | **Valid again:** the old visitor continues the old conversation on the new bot (shown) |
| **Prompt version** (ADR-0039) | Instructions stay while the version is among ten; then the bot's current ones, still reported under the old name (shown) | | The old name means nothing to the new bot |
| **Model, limits, tools** | Change at once, in old conversations too (shown for the model) | | |
| **Budgets and rate limits** | Keep counting | Expire by themselves | Carry over for the rest of the day |
| **Admin records** | Keep their revision's name | Stay (shown), and a scoped user still sees them | Mixed with the new bot's |
| **Conversations** | Stay | Stay; the visitor can't delete them (shown) | Readable again |
| **Pending tool approval** | A removed tool answers `not_found` (read) | `not_found` | |
| **Pending form** | A removed form is `expired` (read) | `not_found` | |
| **Live chat** (0.9) | Turned off mid-chat, it never times out, and the next message from the person closes it as gone (read) | The same | |

What follows:
- **An ID is used once.** A deleted bot leaves a row that keeps its ID taken.
- **Deleting a bot is two steps:** switch it off, then delete its conversations and records, or let them expire. While it is off, visitors must still be able to delete theirs.
- **"Off" isn't "unknown".** An off bot answers `bot_unavailable`; an unknown one answers `not_found`.

## 4. Is a client a group of bots?

| Place | Holds? | Why |
|---|---|---|
| Bot IDs | With a change | `acme/support` is refused: IDs are 1–48 lowercase letters, digits and dashes, and routes, theme addresses and CSS selectors rely on it. `acme--support` works today. |
| Conversations, grants, counters, prompt versions | Yes | All keyed by bot ID; one client's session is refused on another's bot (shown) |
| Embed origins | Yes | Per bot, up to 50 |
| Limits | Yes per bot, **no per client** | Budgets exist per bot, per address and per app. A client's budget needs one more entry in core's reservation, or two bots can spend it twice at once. |
| Console roles | Yes | `{ role, bots }`, with the bots derived from the client (R5, R13) |
| Admin records | Yes in the console, **no in the database** | R2 |
| Visitor identity | **No** | R1 |
| Provider key | **No, until 0.10** | One per app |
| OpenAI conversations and files | **No** | They belong to the key's project, so a client with its own key needs its own conversation store too |
| `onHandoff`, `onLead`, `onUsage` | Yes | Their reports name the bot, so code can route them |
| Live channel (0.9) | **No** | One per app: every client's chats reach one Slack workspace unless code writes a channel that splits them |
| `ADMIN_SECRET` | Yes | The agency's own way in, never a client's |
| Kill switch and `globalDailyTokens` | Yes | They stay the agency's |

**The client's ID is a column of its own.** Nothing should read it out of the bot ID.

## 5. Threats

`THREAT_MODEL.md` ends at T45 on `main` and T49 on 0.9. These are for the pull request that accepts ADR-0040 or ADR-0046.

**A console account rewrites a bot:**
- **What it can reach:** instructions, texts, starters, limits, the model within the list. That is enough to make a bot lie, link to a phishing page or ask for card numbers.
- **What holds it back:** code's registry and ceilings, publishing for `owner` only, the audit log and rollback. No new tool, address, key or origin outside code's list.
- **What ADR-0040 misses:** `privacyUrl`, `widget.css`, and switching off the AI disclosure (section 2).
- **A bad revision mustn't take the bot down.** The last good one goes on, and the error is reported (shown). An instance that starts after the bad publish has no good one and refuses, so the studio must run the same checks before publishing.
- **A stored bot mustn't replace a code bot.** ADR-0040 makes the same ID in both a setup error. That lets a console account stop the whole app by naming a bot. The code bot should win, with an error reported.

**One client's account reaches another client's bots:**
- **By signing tokens (R1).** Whoever signs for one audience can sign for all of them, because the signer writes the audience. This needs a secret per client, and a separate one for the console.
- **By an ID (R3).** Publishing under another client's bot ID moved that bot's live pointer to a revision its client can't read, and new instances refused the bot. A composite key on `(bot_id, tenant_id)` and write policies on the list closed it.
- **By a pooled connection.** `set_config('app.tenant_id', …, false)` left the client's ID on the connection for the next request. With `true` inside a transaction it didn't.
- **By the database role.** The table owner bypasses the policies until `FORCE ROW LEVEL SECURITY`, and a superuser always does. Many hosted databases hand out one powerful role, so the studio must check its role at startup and refuse a superuser or `BYPASSRLS`.
- **By an origin.** A client's admin adds an origin they don't own. `frame-ancestors` then lets that site embed the client's own bot: it spends that client's budget and nobody else's. Keep it within code's list anyway.
- **By the console.** A bot outside the scope answers as an unknown one (shown).
- **By content.** An agency's `owner` who opens a client's bot sees text the client wrote. It is rendered as text, never HTML.

## 6. The public API the port needs (ADR-0006)

- **`BotSource`** and **`BotSourceEntry`**, from `@boldare/askdare/next`: `list(signal)` and `get(entry, signal)`.
- **`bots` accepts one source** beside `BotHandle`s.
- **`admin.console.allow` accepts a function** from a `sub` to a role, or to a role and bots.
- **Asynchronous variants** of `getChatConfig` and `getEmbedConfig`, when an inline chat or a custom embed page needs a stored bot. They can come after the port.
- **Not needed:** the registry, the cache's options, or a way to pass raw bot data to core. The source calls `defineBot`, which is public already.

This differs from ADR-0040, where the source hands core data and core validates it. Then core would have to know which data the database may hold. With `defineBot` in the source, that stays in the studio, and any other source gets the same checks.

## 7. Conflicts with 0.9 and 0.10

- **0.9, live chat (ADR-0044):** the list of live bots must be asked per event; R16; one channel per app.
- **0.9, themes:** `widget.themes` is data and fits.
- **0.9, provider profile (ADR-0042):** its startup check already runs per bot, so it fits the port. One provider per handler means every stored bot runs on it until 0.10.
- **0.9, AI marking:** on by default, and stays in code (section 2).
- **0.9, eval fingerprints:** they read the bot, so a draft can be evaluated once `eval` can name one. A draft put in `versions` works today for its instructions, not for its model or limits.
- **0.10, a provider per bot:** the key must come through the same source entry or a resolver beside it. 0.10's x1 (ADR-0047) should know that a key can change without a deploy, and that changing provider mid-conversation drops the other provider's stored items.
- **Hot files:** the port changes `handler.ts`, `create-chat-handler.ts` and `admin-console.ts`. It can't run beside another task that does.

## 8. Prior art

- **Langfuse, prompt management:** clients cache a prompt for 60 seconds, serve a stale one at once and refresh in the background. A fallback in code is used only when nothing is cached and the API is down ([caching](https://langfuse.com/docs/prompt-management/features/caching)). The port takes the same shape, without the fallback: askdare answers `bot_unavailable` instead.
- **Vercel's edge configuration store:** writes take up to 10 seconds to spread, and it isn't meant for data needed right after a write ([limits](https://vercel.com/docs/global-config/global-config-limits)). A window of about 30 seconds is ordinary.
- **PostgreSQL:** superusers and `BYPASSRLS` roles always bypass policies, owners do unless forced, and referential checks bypass them too ([row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)). All three shaped R3.
- **Payload's multi-tenant plugin** isolates tenants in application code. A 2026 advisory let a signed-in user assign themselves to another tenant ([CVE-2026-105860](https://advisories.gitlab.com/npm/@payloadcms/plugin-multi-tenant/CVE-2026-105860/)). Membership must be writable by the agency or the client's owner only, and checked by the database too.
- **Chatbase** added permissions per agent for a workspace's members, clients included, in September 2026 ([changelog](https://www.chatbase.com/changelog/agent-level-permissions-here)). That is the model of ADR-0034's scoped roles.
- **Botpress** advises agencies to give each customer a workspace of its own ([workspaces](https://docs.botpress.com/studio/get-started/configure-your-workspace/)). The askdare equivalent, one deployment per client, needs none of the studio's client features and isolates fully.
