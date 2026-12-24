# Spike s12: bots from a database

- **Brief:** `tasks/studio-s12-audit-and-spike.md` (deleted by the branch that finishes it; see git history). Feeds [ADR-0040](../../docs/adr/0040-studio.md), which stays Proposed until the maintainer decides.
- **Audit first:** [AUDIT.md](AUDIT.md) ranks the risks (R1–R17 below).
- **Prototype:** the local branch `spike/s12-studio-prototype`, never merged. Its `spikes/s12-studio/README.md` says how to run it, and `results.txt` holds every observation quoted here.
- **Setup:** core as 0.9 will ship it, the real request handler with a fake model, and Postgres 17 in Docker on the same laptop. Date: 2026-12-24. **Cost:** nothing; no provider was called.

## Verdict

**The port: go.** It is small, costs a request nothing measurable and changes nothing for bots in code.

**The studio: build it in two halves.**
- **Studio 0.1, for one team:** go, after the port.
- **Clients (0.2):** not yet. Four things must exist first, and three of them are in core. Until then, an agency that needs isolation runs one deployment per client.

**Decided by the maintainer on 2026-12-24:** the port and studio 0.1. ADR-0040's open questions are still to be answered in its acceptance pull request.

**Conditions for the port:**
1. The source hands core bots made with `defineBot`, not raw data.
2. Every startup check also runs on each revision as it loads.
3. The last good revision goes on when a new one or the database fails. Without one the bot answers `bot_unavailable`.
4. A code bot wins over a stored one with the same ID, and the error is reported.
5. Unknown IDs are answered from the list in memory.

**Conditions for clients:**
1. **An identity secret per client, and a separate one for the console** (R1, core).
2. **A budget that several bots share** (R7, core).
3. **A provider key per bot** (0.10, core), with a conversation store per client when conversations live at OpenAI.
4. **A written decision on R2:** conversations and admin records carry no tenant, so Row Level Security doesn't protect them.

## What the prototype measured

### The cache

One list of live bots per instance, read at most every 30 seconds. One read per bot and revision, then kept.

| Case | Local | +2 ms per round trip | +20 ms per round trip |
|---|---|---|---|
| Bot in memory, list fresh | 0.0002 ms | the same | the same |
| List 30–60 s old: served at once, refreshed behind | 0.008 ms | 0.01 ms | 0.02 ms |
| List over 60 s old: the request waits for it | 1.7 ms | 2.7 ms | 22 ms |
| New instance: list, then the bot | 4 ms | 12 ms | 105 ms |

Medians; the added delay is simulated.
- **A request with a stored bot in memory takes the same time as with a code bot** (`GET /config`, 0.017–0.020 ms for both).
- **Listing 500 bots takes 0.6 ms.** One query per 30 seconds per instance, however many bots or visitors.
- **Row Level Security's transaction** makes a read 1.0 ms instead of 0.27 ms: four round trips instead of one. With the list, a new instance makes five. A far database makes that visible, so 0.1 should put them in fewer trips.
- **2,000 requests for unknown IDs made one query.**

### Publishing during a conversation

- **A turn in progress finished on the revision it started with,** though the instance loaded the new one meanwhile.
- **The next turn of that conversation kept its old instructions but ran on the new model.** ADR-0039 pins instructions only. Limits and tools follow the new revision too.
- **After ten more publishes the old instructions were gone.** The conversation went on with the current ones, was still reported under the old name, and one warning was logged. ADR-0039 allows ten versions, and a visitor's conversation can be resumed for 30 days, so a team that publishes every day meets this.
- **A revision that didn't load** (a model code doesn't list) left the running instance on the last good one. A new instance answered `bot_unavailable`.

### A database outage

| | Instance that knew the bot | Instance that had never loaded it | Code bot |
|---|---|---|---|
| **Connections refused** | Answers | `bot_unavailable` at once | Answers |
| **Database hangs** | Answers; one request waits 1 s | `bot_unavailable` after 1 s, then at once | Answers |

- The 1 second is the test's connection timeout.
- After a failure the source is left alone for 5 seconds, so an outage doesn't cost every visitor a timeout.
- Both kinds recovered without a restart.
- **On serverless hosts many instances are new,** so during an outage some visitors get `bot_unavailable`. ADR-0040 accepts this.

### Access through a function

- **It works:** a changed role or a removed user ended the session at the next request. A client without bots could sign in and saw none.
- **When the lookup failed, nobody got in,** except with `ADMIN_SECRET`.
- **With the bots in the session, a new bot signed the client's people out.** With the bots read on each request it didn't, and they saw the new bot at once.
- **The session token** is 488 bytes for one bot, 7.8 KB for 200 and 15 KB for 400. Reading the bots per request keeps it at 443 bytes. Proxies commonly limit a header to about 8 KB (not tested).

### One database, two clients

- **Both clients' bots answered through one source,** and one client's session was refused on the other's bot.
- **Row Level Security held for the app's role and for a forced owner.** Without `FORCE` the owner saw both clients' rows; the superuser always did.
- **Policies alone left two holes** for a bug in the studio's own code: a row could point at the other client's bot, and the list of live bots could be changed. Publishing under the other client's ID took that bot down on new instances. A composite foreign key and write policies on the list closed both.
- **A forced owner can't add a foreign key to existing rows:** Postgres checked them under the policy, saw none and refused valid data. Migrations need a role or a step of their own.
- **A shared budget worked** with one more entry in core's reservation: two bots of one client stopped together after 40 turns, while the other client's bot went on. The same run with a large budget never stopped.

### Signing secrets

- **With the secret a site's backend uses for `askdare('identify')`, the test signed in to the console as the owner,** and as a visitor of another client's bot.
- **This is by design today** (ADR-0009: "Anyone with the secret can sign in as anyone"), and fine while one team owns every bot. It isn't once clients hold the secret.
- **It already matters without the studio** to an app whose bots serve several companies' sites.

## ADR-0040's open questions

| # | Question | Recommendation | Evidence |
|---|---|---|---|
| 1 | **Name** | `@boldare/askdare-studio`, as proposed | None from the spike. Nothing in the audit speaks against it. |
| 2 | **Where the UI lives** | In the console, as proposed | Sign-in, roles and scope worked for stored bots with the console's own code. A page of its own would repeat all three. No screens were built. |
| 3 | **Who publishes** | `owner` only, as proposed; no fifth role | ADR-0034's scope already makes a client's `owner` an owner of its bots only. An `editor` can be added later without changing stored data. |
| 4 | **Instructions** | Strings per language, no templating, as proposed | Strings passed through versions, publishing and the cache with nothing new. Nothing needed a placeholder. |
| 5 | **Mixing code and stored bots** | Allowed. **Change:** the code bot wins and the error is reported, instead of a setup error | Mixing worked, and code bots answered through both outages. A setup error would let a console account stop the whole app by naming a bot. |
| 6 | **Freshness** | 30 seconds, as proposed. **Add:** serve a stale list up to 60 seconds, then wait for a new one | The table above. A change arrives within 30 seconds and one request on a busy instance, and at once on an idle one. |
| 7 | **Stores** | Memory and Postgres, as proposed | Isolation between clients rests on Row Level Security, which Upstash doesn't have. |
| 8 | **Knowledge in 0.1** | No; picked by name, as proposed | Not prototyped. Picking by name worked for models and refuses a name code doesn't list. |

**A ninth question the ADR should answer: what does a conversation keep when a new revision is published?**
- **Recommended:** instructions only, as ADR-0039 has it, said plainly in the studio, with the last nine revisions kept.
- **Alternative:** the whole revision. A conversation would then never mix old instructions with a new model or tools. But a lower budget, a removed tool or a safer model wouldn't reach open conversations for up to 30 days, which is worse when the change is a fix.

## What the maintainer's decisions of 2026-12-04 need

| Decision | Holds? |
|---|---|
| **An overlay; code-only apps pay nothing** | Yes. All 3,547 existing tests passed unchanged. Import and export weren't tried. |
| **Clients exist only in the studio** | Yes for the word "client". But core must gain a shared budget and an identity secret per bot. |
| **Bot IDs as `acme/support`** | No. Core refuses the slash, and it would reach routes, theme addresses and CSS. Use `acme--support`, with `--` forbidden in both halves, 48 characters together. |
| **`tenant_id` on every row, with Row Level Security** | For the studio's tables only (R2) |
| **Keys through a resolver** | Not tried; it waits for 0.10 |
| **Users, roles and configuration in the studio** | Yes, with `allow` as a function |

## What it costs

- **The port:** the prototype added a 187-line file and changed eight others by about 210 lines added and 107 removed. The public API gains two types, one form of `bots` and one form of `allow`. As a product it is **two pull requests** (the source; `allow` as a function), plus tests, docs and an ADR-0006 entry. Both touch hot files.
- **Before clients:** **two more in core** (identity secrets; the shared budget), plus 0.10's provider key per bot.
- **Studio 0.1:** the large part. The store with migrations and contract tests, drafts and publishing, users and invitations, the audit log, and the console's screens. For scale, `askdare-postgres` is 2,805 lines and `askdare-admin` 1,493, without tests. Expect **about five to seven pull requests**. This is an estimate from the list of parts, not a measurement.
- **Afterwards:** a schema to migrate and a second way to configure a bot, for as long as the package lives.

**If less is wanted,** the port alone is useful: an app can keep its bots in its own table or CMS, with no studio to maintain.

## Not verified

- **A real serverless host, a real network and a connection pooler** such as PgBouncer. The delays were simulated.
- **A real model.** The turns used a fake one.
- **Live chat across a publish or an outage.** R16 comes from reading the code.
- **Any screen,** the import and export of bots, drafts in the playground, and evaluating a draft.
- **Keys:** encryption, rotation and a provider per client.
- **The newest commit of `fix/live-chat-hardening`,** which the prototype's base doesn't have.
- **The prototype's code** had no security review. It is evidence, not a starting point to merge.
