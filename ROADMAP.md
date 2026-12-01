# Roadmap

Where askdare is going, release by release. This file holds the direction only:
- **Decisions** that are expensive to reverse are [Architecture Decision Records](docs/adr/README.md).
- **Tasks and their status** live in [`tasks/`](tasks/README.md), one file per task.

A change to what a release contains comes as a pull request to this file.

## Direction

askdare is the website chatbot a team owns in code: self-hosted in their Next.js app, safe for anonymous visitors, compliant with AI transparency and accessibility rules out of the box, with the features buyers expect from hosted support bots (handoff, leads, analytics) and no fee per resolved conversation.

- **What we don't compete on:** chat UI primitives. AI SDK, AI Elements and assistant-ui own that space; askdare interoperates with them instead (0.9).
- **How releases are cut:** each minor tells one story. Breaking changes stay allowed in 0.x ([ADR-0006](docs/adr/0006-support-matrix-and-versioning.md)), and 1.0 comes after real production use, not on a date.
- **How decisions change:** an accepted ADR is never rewritten. A new ADR supersedes or extends it and says why.

## Released

- **0.2.0, the chat inside your page:** the headless React API and inline chat (ADR-0011), `add ui`, answer ratings, `onUsage` and the OpenTelemetry add-on (ADR-0012), browser events (ADR-0013).
- **0.3.0, talk in more ways:** one-click deploy for Vercel, reply options (ADR-0015), runtime language step 1 (ADR-0014).
- **0.4.0, settle in:** texts per language and switching language in place (ADR-0014), tool cards with `toolRenderers` (ADR-0017), your own page in the widget's iframe with `embedPath` and `EmbedRoot` (ADR-0018).
- **0.5.0, compliance-ready:** the AI notice everywhere with the `Disclosure` primitive, WCAG 2.2 AA with a conformance statement, opt-in moderation and guardrails (ADR-0019, ADR-0022), an optional Turnstile human check and `limits.requireSharedStore` (ADR-0023), built-in Czech, German, Spanish, French and Italian, a compliance guide, and the public API clean-up: `BotHandle`, exported `ERROR_CODES`, Node.js 26 (ADR-0020, ADR-0021). Also the 0.4.x hygiene: error logs without visitor text, faster streaming Markdown, `doctor` warning about model shutdown dates, and a clear error for context overflow.

- **0.6.0, own your data:** a `ConversationStore` port with OpenAI Conversations as the default, `memoryConversations()` and the Postgres add-on `@boldare/askdare-postgres`, so turns replay with `store: false` and zero-data-retention setups work (ADR-0024); a retrieval port with pgvector behind the `search_knowledge` tool and `askdare kb sync` to either index (ADR-0025); both split out of `ModelGateway` (ADR-0026); history paged beyond 100 items; resuming an answer after a dropped connection, with the Upstash turn log (ADR-0027); opt-in compaction for your own store (ADR-0029); the `onTranscript` hook (ADR-0016).
- **0.7.0, support-grade** (2026-11-29, with `@boldare/askdare-admin` 0.1.0, `@boldare/askdare-postgres` 0.2.0, `@boldare/askdare-upstash` 0.3.0 and `@boldare/askdare-otel` 0.1.5): handoff to a person with `onHandoff`, `webhookHandoff` and `emailHandoff` (ADR-0030); forms and leads with `defineForm` and `onLead` (ADR-0031); the admin console, the `AdminStore` port with memory, Postgres and Upstash stores, `sweep()` and the dashboard add-on (ADR-0032), redesigned in askdare's look before the release; a greeting next to the launcher and an unread badge, in a smaller loader that works under Trusted Types (ADR-0033). Checked live before it shipped: the Upstash stores against Upstash, `handoff` and `show_form` against the OpenAI API, the console end to end, and the greeting with VoiceOver on macOS (not NVDA or iOS). Left for later, with a release each: live chat and stopping the bot after a handoff (0.9); a form that triggers an answer, finer admin metrics and the greeting following a language switch (0.8); lead values in the admin store (0.9, only if ADR-0031 is revisited); email adapters, prefilled fields and bot-defined handoff reasons (Later).

## 0.6.x: patches

What the 0.6 review left open and fit in a patch, from "Known gaps" below, done in parallel before the 0.7 tasks and merged into `main`: h1, resume after sign-in (#192); h2, no rating for a replaced answer (#196); h3, `doctor`'s store timeout (#193); h4, an index for the Postgres compaction lookup (#190); h5, regional endpoints documented (#194); h6, the chat-client half of h1: the live stream no longer hands back an anonymous resume token after sign-in (#201). They shipped as 0.6.1 on 2026-11-27. One piece stays open in "Known gaps": a contract run against the EU endpoint, which needs a key from an EU-residency project.

## 0.7.x: showing the admin console

The console works only for whoever runs askdare, so a visitor to the site can't see it, and a developer has to read the whole guide before trying it. Two docs tasks, in parallel, now that the console redesign (#226) shipped in 0.7.0:
- `0.7-d2`, done: screenshots of every view in `docs/admin.md`, a 31-second video on the site's console card and in the README, and the dashboard on its card, recorded with `tools/recording/` (`record:console`, then `edit:console`) on the e2e mock;
- `0.7-d3`, done: ["Try it locally"](docs/admin.md#try-it-locally), the console on your own machine in two minutes, linked from getting started and the site.

## Ready to release: 0.8.0, quality and reach

Built on `release/0.8` between 2026-11-29 and 2026-12-01 (decisions x1 to x6 with spike s11; tasks b1, a1, a2, e1, s1, m1, q1 to q4, v1 to v4, f1 to f3, t1 to t4, h1, h2, the eval cost task and z1), with ADR-0034 to ADR-0039 accepted and amended as built. [`0.8-y1`](tasks/0.8-y1-release.md) releases it, with `@boldare/askdare-s3` and `@boldare/askdare-mcp` published for the first time. What it contains:
- **`askdare eval`** ([ADR-0035](docs/adr/0035-eval.md)): test cases in the app's repository (`evals/*.eval.json`, with a JSON Schema), run against the running app through `POST <basePath>/eval`; deterministic checks (facts, citations, no invented sources, `notSay`, handoff, form, tools) gate CI, graded checks from a grader model the app picks are reported only; a 3-run baseline, regressions per case with a noise band, a token budget, JUnit and JSON reports, and `eval.serviceTier: 'flex'` for cheaper runs. The console's **Tests** view runs the same cases, and a 👎 answer drafts a case with personal data masked.
- **Prompt versions and A/B tests** ([ADR-0039](docs/adr/0039-prompt-versions.md)): `version`, `versions` and `experiment` in `defineBot`, a split by visitor, sticky per conversation; `version` on every report and admin record (Postgres migration 2 of `admin`), the dashboard's Version filter and Versions view, the playground's picker and `askdare eval --version`.
- **More tools** ([ADR-0038](docs/adr/0038-tools.md)): `httpTool` with a fixed URL template; `limits.remoteCalls` (`perTurn`, `perBotPerDay`, `perVisitorPerDay`); web search, off by default, as a fallback after the documents; the visitor approving a call in the chat (`approval: { summary }`, the `ToolApproval` primitive, additive in protocol version 1); and the MCP add-on `@boldare/askdare-mcp`, with an allowlist, fingerprints and approval for tools that may write. `onUsage` and the OpenTelemetry spans name each call's `kind`.
- **Model settings** ([ADR-0036](docs/adr/0036-model-settings.md)): reasoning effort and verbosity on a bot's `model`, sent on every call of the bot, checked by `doctor` against the model.
- **Attachments in your own storage** ([ADR-0037](docs/adr/0037-file-store.md)): the `FileStore` port with `memoryFiles()` and `fileStoreContract`, the S3 add-on `@boldare/askdare-s3` (AWS S3, R2, MinIO), and `createChatHandler({ files })`, which sends files inline from the store with an item conversation store, `attachments.maxPerConversation` (8) and deletion with the conversation and by `sweep()`. Also: a conversation whose OpenAI file expired keeps working (h1), and images and PDF pages reserve what the newest models read (h2; `maxPdfPages` now 40).
- **The console for teams** ([ADR-0034](docs/adr/0034-console-roles.md)): roles `viewer`, `reviewer`, `developer` and `owner` with an optional bot scope, checked on the server for every action; an owner deletes a conversation for a deletion request; a read-only demo console on the site (`/demo-console`) and the site's own console behind Google sign-in.
- **Room in the chat first** (b1): the React entry and the headless case made smaller before approval took 526 and 321 bytes; `marked` 18.3.0 for its two quadratic-time fixes. 344 bytes are left in the React entry and 292 in the headless case, so the next feature that reaches the chat makes room first (ADR-0028).

Versions, as `changeset status` gives them: `@boldare/askdare` 0.8.0, `@boldare/askdare-admin` 0.2.0, `@boldare/askdare-postgres` 0.3.0, `@boldare/askdare-upstash` 0.4.0, `@boldare/askdare-otel` 0.2.0, and the new `@boldare/askdare-s3` and `@boldare/askdare-mcp` at 0.1.0.

**Checked live before the release** (2026-12-01, on `gpt-6-luna`, about 0.17 USD in all; results in each ADR's "As built"): model settings on every step and on compaction, and in `doctor`; the eval grader and a run of the site's set at Flex; web search with `max_tool_calls` (fixture recorded); approval with OpenAI's conversation store, the developer note included; inline files over ten turns (4 to 11 s to first text, 98 to 99% cached from the second turn) and OpenAI's 50 MB limit (it counts decoded bytes); `@boldare/askdare-mcp` against DeepWiki's MCP server with a real model. They found two bugs, each fixed on its own branch into `release/0.8`: a default OpenAI conversation failed every turn once one of its files expired (`fix/expired-file-openai-conversation`), and `askdare eval` stopped instead of waiting when Flex had no capacity, which OpenAI reports inside the stream (`fix/flex-unavailable-in-stream`).

**Not checked live:** `@boldare/askdare-s3` against real AWS S3 and R2 buckets, and the Upstash admin store with versions against Upstash itself; the maintainer decided on 2026-12-01 to release 0.8.0 without them, since CI runs both against MinIO and Redis behind the REST proxy. Also a Flex 429 and a model without Flex. After the release, [`0.8-y1`](tasks/0.8-y1-release.md) re-syncs the docs bot's vector store (last synced 2026-11-16, before the 0.8 guides) and then records a 3-run eval baseline of the site's set.

**Planned for 0.8 and not done,** each moved: `npx @boldare/askdare init` turning the console on with a generated `ADMIN_SECRET` (with the CLI's next change); from 0.7's follow-ups, a form whose submission runs a model turn, admin metrics per conversation (handoff facts, a better "unanswered" signal, more dashboard queries) and the greeting following a language switch. All four are under Later until a release takes them.

## 0.9: open

- **A second provider path** ([ADR-0026](docs/adr/0026-provider-path.md)): OpenRouter as a stateless provider profile of the existing OpenAI gateway, on 0.6's own store and retrieval. A profile carries its capabilities, the request fields its provider needs (such as `cache_control` for prompt caching), the forced-last-step note and an error classifier. Support covers verified models only, listed in the docs: Claude Haiku 5.5 passed spike S6b, `gpt-oss-120b` did not.
- **Verify Hugging Face and local servers** for a profile each: rerun the S6b probes in `spikes/s6b-open-responses/` with a funded Hugging Face account (about 5 USD) and, for Ollama or another local server, on a machine that can run a model with tools. What to look at: errors that arrive as HTTP 200 with `response.failed`, and Hugging Face refusing `allowed_tools`. S6b couldn't run either (402 without credits; the 16 GB laptop froze), so they are not verified, not rejected.
- **Native adapters** (Claude first, as `@boldare/askdare-anthropic`) stay an option for when a client needs them, under ADR-0026's conditions: a public `ModelGateway` port, reply options before the answer, and no voice or moderation.
- **Interop:** expose the chat stream to AI SDK UI messages or AG-UI, so those ecosystems can use askdare's backend.
- **Handoff adapters and live chat:** Slack, HubSpot and Zendesk. With a person writing in the chat, a setting stops the bot after a handoff (ADR-0030), and a person's reply reaches the widget as `message.received`, so the unread badge counts it (ADR-0033).
- **Handoff and lead records in the admin store,** beyond counts, only if ADR-0031's "askdare stores no form values" is revisited for these adapters (ADR-0032).
- **`askdare eval` skips unchanged cases:** reuse a case's baseline result when the case, the bot's prompt version, its model and settings, and the knowledge it searches haven't changed since the baseline, so a run pays only for what a change can move. Needs the baseline to record what it ran against, such as a hash of the instructions and of the synced documents (ADR-0035). The maintainer chose it for 0.9, after 0.8's path filters and Flex.

## The studio: bots managed in a database (own track)

An opt-in package, `@boldare/askdare-studio`, released on its own from 0.1.0: bots, console users, roles and an audit log kept in the app's own database and edited in the console, with code still deciding which tools, knowledge, models and budget ceilings a bot may use. Core stays database-free and gains one port. Proposed in [ADR-0040](docs/adr/0040-studio.md); its eight open questions stay open until the audit and spike report.

Planned, not started (2026-11-30): no work and no task files until the maintainer schedules this track. Then, in this order:
- **s12, the audit, then a spike.** Its task file is written when the track is scheduled. The audit comes first and covers:
  - everything that assumes bots are fixed code: the handler's startup checks, `server/handler.ts`'s bot map, `getChatConfig` and `getEmbedConfig`, `embedPath` in `proxy.ts`, the console, `doctor`, limits and the loader;
  - each `BotDefinition` field: database, registry by name, or code only;
  - state keyed by bot (sealed grants, budgets, admin records, resume, prompt versions) across a new revision, a deleted bot and a recreated one;
  - the threat model for a console account that rewrites a bot;
  - the public API the port needs (ADR-0006);
  - conflicts with the 0.8 work;
  - prior art (prompt management tools, bot builders, edge config).

  The spike then prototypes only what the audit ranks as risky, on a branch that is never merged. It measures the cache's latency, publishing during a live conversation, a database outage and access through a function form of `allow`. `FINDINGS.md` gives evidence for each open question and a go or no-go for the port;
- the bot source port in core, in a core minor set when that release is planned, before 1.0 freezes the API;
- studio 0.1.0: instructions, texts, greeting, model and settings, limits and an off switch per bot; drafts, publish and rollback as prompt versions (ADR-0039); users, invitations and roles (ADR-0034's four); the audit log; memory and Postgres stores;
- later, a task each: forms, tools and knowledge picked from code's registry, experiments in the UI, uploading documents to knowledge, Upstash if asked.

## 1.0: stable

API freeze, a support policy and a migration guide from 0.x. We cut 1.0 once two or three teams have run 0.7 or later in production and two minors have shipped without breaking the API.

## Known gaps

What 0.6, 0.7 and 0.8 leave open, found by their tasks and reviews. Each line names where it goes; a release that takes one moves it into its own section. 0.7.1 closed two (the playground offers `handoff` and `show_form`; the dashboard formats numbers in English), and 0.7 two more: transcripts kept in the admin store are deleted with their conversation (an app's own `onTranscript` copies stay the app's to delete, and the docs point to `admin.transcripts`), and `sweep()` on the handlers is the sweep helper in core, so a cron route no longer imports `openai`.

**Data that still reaches or stays at OpenAI** ([own your data](docs/own-your-data.md#what-stays-at-openai)):
- **Attachments** without a file store are stored in OpenAI Files until they expire (30 days) or the conversation is deleted, and Files isn't eligible for Zero Data Retention. With your own conversation store and a file store (`createChatHandler({ files })`, such as `s3Files()` from `@boldare/askdare-s3`), they stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI ([ADR-0037](docs/adr/0037-file-store.md), 0.8-f3). What's left: the default `openaiConversations()` still needs OpenAI Files, and such a conversation can't outlive its files: once one expires, the visitor starts a new conversation.
- **Regional endpoints: no live run yet.** `OPENAI_BASE_URL` points every askdare client at a regional endpoint, and [Deployment](docs/deployment.md#regional-openai-endpoints) says what OpenAI's EU endpoint covers (everything askdare calls except the default Conversations API). Probed on 2026-11-26 with a Global project's key: the EU host routes, but answers 401 on responses and conversations without a residency project. The full contract and smoke run still waits for a key from an EU-residency project, which needs OpenAI's sales team ([Live testing](docs/live-testing.md#against-a-regional-endpoint)). A patch, as soon as a key is available.
- **No model request without OpenAI** until another provider path exists. 0.9 ([ADR-0026](docs/adr/0026-provider-path.md)).

**Left open by 0.8** (each found by its task; see the ADRs' "As built" sections):
- **Not verified against hosted services:** `@boldare/askdare-s3` 0.1.0 ships without a run against AWS S3 or Cloudflare R2, and the Upstash admin store's prompt versions without a run against a hosted Upstash database (the maintainer's decision, 2026-12-01). CI covers both against MinIO, with path-style URLs, and Redis behind the REST proxy. The live runs in [Live testing](docs/live-testing.md#the-s3-file-store-against-aws-s3-and-r2) and `ASKDARE_TEST_UPSTASH=1`, before the next release that changes either. 0.8.x.
- **`askdare eval`'s token estimate is low:** about half of what a case really spends with re-runs and the grader (ADR-0035, the live run at the release). 0.8.x.
- **An empty OpenAI account looks like an outage to `askdare eval`:** the route maps `insufficient_quota` and `credit_balance_exhausted` to `upstream_error`, and the CLI's message names both. A code of its own needs the protocol. Later.
- **Graded eval checks don't gate CI** until a person grades the 60-answer sample s11 prepared (ADR-0035, decision 3). An amendment then lets `correct` fail a run.
- **The dashboard's costs leave out web search fees:** admin records don't carry `webSearchCalls` (it reaches `onUsage`). With the console's next change.
- **The widget says "Using web_search…"** during a web search, the generic tool status; a text of its own needs the chat's texts. When the chat's texts next change.
- **Finding a conversation's 👎 in its review** reads the bot's ratings of the days it was active, at most 500, so a later rating or one past those pages isn't marked; a query by conversation would be a change to every admin store (ADR-0035, "As built in 0.8-q4"). On request.

**Release and CI:**
- **Auto-merge is off in the repository.** A note for the maintainer, not a task: pull requests are merged by hand until the maintainer changes the setting.

**Stores that survive a deploy:**
- `doctor` warns about an in-memory admin store in production, but not about in-memory rate limits or an in-memory turn log, which reset on every deploy and differ per instance. A check for each store `createChatHandler` falls back to in memory. 0.8.x (0.8 didn't take it).
- Rotating `CHAT_SECRET` changes visitor pseudonyms and invalidates sealed references, so the dashboard counts returning visitors as new and old review links stop opening; records stay. Document how to rotate, and decide whether pseudonyms get a key of their own that outlives a rotation (an ADR if so). 0.8.x for the docs (0.8 didn't take it), the key split if someone needs it.
- Exporting or backing up admin records (the dashboard's history) is left to the store's own backups (Postgres, or Upstash's paid plans). Later, on request.

**Smaller items:**
- A message sent at the moment a compaction is stored gets a "please wait" error (documented in [ADR-0029](docs/adr/0029-compaction-for-item-stores.md)). Later.
- A note that `POST /handoff` or `POST /forms` appends while a turn on an item store is still running can make that turn's next append conflict, and the visitor sees "conversation busy" (ADR-0030, "As built"). 0.8.x (0.8 didn't take it).
- No browser event when a handoff is requested or a form is sent: the headless budget had no room for the 78 bytes. Later, if analytics asks for them.
- The console's playground doesn't show a turn's usage, which reaches `onUsage` only after the stream closes. Later.
- The launcher greeting and the unread badge were checked with VoiceOver on macOS only, not NVDA or VoiceOver on iOS. Before the next greeting change.

## Later

Ordered when a release is planned:
- the console for teams, after 0.8's roles: a record of who opened which transcript; a CSV export of costs and conversations; alerts when a budget runs low or 👎 ratings jump; notes and a status on a conversation ("reviewed", a tag); erasure across all of a signed-in visitor's conversations, which needs an `AdminStore` query by visitor (ADR-0034, when written);
- other channels (Slack, Teams, WhatsApp) through a chat SDK;
- voice conversations;
- native adapters for other model providers (ADR-0026);
- PDF, DOCX and PPTX on the own knowledge path, built in or through an extractor the site supplies (ADR-0025);
- searching before the turn without a tool, and an in-process knowledge index for small static sites (ADR-0025);
- adopting an anonymous conversation at sign-in (`reassign`, ADR-0024), and a Postgres turn log (ADR-0027);
- right-to-left layouts;
- business hours, copying and exporting a conversation;
- a `CustomEvent` for GTM ([ADR-0013](docs/adr/0013-browser-events.md));
- from 0.8's plan, not built in 0.8: `npx @boldare/askdare init` turning the console on with a generated `ADMIN_SECRET`; a form whose submission runs a model turn, as an opt-in per form ([ADR-0031](docs/adr/0031-forms-and-leads.md)); admin metrics per conversation: handoff facts per conversation so the resolution rate isn't a daily ratio, a better "unanswered questions" signal than the citation heuristic, more dashboard queries with their Upstash backfill ([ADR-0032](docs/adr/0032-admin-store.md)); the greeting's text following a language switch while it is shown ([ADR-0033](docs/adr/0033-greeting-and-loader-budget.md));
- from the 0.7 decisions, each only when someone asks: ready-made email adapters (Resend, Postmark) as small add-ons ([ADR-0030](docs/adr/0030-handoff.md)); handoff reasons a bot defines itself (ADR-0030); form fields the model fills in, which first needs an ADR on prompt injection ([ADR-0031](docs/adr/0031-forms-and-leads.md)); a `POST <basePath>/sweep` route for cron services ([ADR-0032](docs/adr/0032-admin-store.md)); a greeting shown once per session even when the visitor ignores it, which would need storage before the visitor acts ([ADR-0033](docs/adr/0033-greeting-and-loader-budget.md)).

Considered and not planned: price tables in the core (the app passes prices, ADR-0032); loading the greeting as a second script (ADR-0033's fallback, only if the 5.5 KB budget must shrink again); shorter console warnings in the loader (only if the budget gets tight).

## How we track work

- **Tasks live in the repository,** in [`tasks/`](tasks/README.md): one file per task, with its status, lane and dependencies. Only the next release gets task files; anything further out is a section or a line above.
- **The task file is the whole brief** for whoever picks it up, person or agent: the goal, the ADRs to read, the files it may touch and those it must not, the Definition of Done and the tasks it depends on.
- **The pull request that finishes a task deletes its file,** so `tasks/` lists only open work.
- **GitHub issues are for users:** bug reports and feature requests. Roadmap work doesn't go there.

### Lanes and hot files

Work runs in parallel lanes. A **hot file** is changed by one task at a time, because those files meet in every feature; tasks that share none can run side by side. Paths are under `packages/askdare/src/`:
- `protocol/*` and `docs/protocol.md`;
- `chat/state.ts`, `chat/reducer.ts`, `chat/store.ts` and `chat/events.ts`;
- `bot/define-bot.ts`;
- `i18n/texts.ts`;
- `react/headless.ts`;
- `embed/loader.ts`, which has a 5.5 KB budget (ADR-0033);
- `i18n/locales/*`, changed together with `i18n/texts.ts`;
- `server/handler.ts`, which every 0.7 feature mounts into.

Two shared files don't make a task hot:
- **The API snapshot** (`api/askdare.api.txt`) is generated. A task that changes the public API rebases and regenerates it (`pnpm --filter @boldare/askdare api:update`) instead of merging it by hand.
- **ADR-0006** is updated once per release, by its z1 task, from the public surface the release's ADRs list. Other tasks don't edit it.

New ADRs written at the same time take numbers reserved in their task files (0030 to 0033 for 0.7), so parallel pull requests don't collide.

| Lane | What runs in it | Hot files |
|---|---|---|
| Organization | The roadmap and `tasks/` | No |
| Hygiene | Patches on `main` | No |
| CI | Workflows, visual baselines, the starter check, the site's end-to-end tests | No |
| Decisions | A release's ADRs, accepted or amended by the tasks that build them, and its z1 and y1 | No |
| Docs | A release's guides | No |
| Ports | New modules inside `packages/askdare` that no hot file reaches yet | No |
| Add-ons | `packages/askdare-*` | No |
| Loader | `embed/loader.ts`, which no other task changes | Its own |
| Core | Work on hot files, in the order a release sets | **Yes** |

0.7 was merged through `release/0.7`, and that branch is done. 0.8's decisions, spike and docs land on `main`; its code lands on an integration branch `release/0.8`, created from `main` when the first code task starts (creating it needs the maintainer's yes), and its y1 merges it into `main`. 0.7.x patches keep landing on `main` meanwhile, and `release/0.8` merges `main` in after each.

**Branches.** Patches land on `main` with `--no-ff` and ship as they are ready. Every 0.7 task targeted the integration branch `release/0.7` ([RELEASING.md](RELEASING.md)), created from `main` on 2026-11-26 and holding every 0.6.x patch; task y1 merges it into `main`.
