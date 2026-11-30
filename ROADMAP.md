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

## 0.8: quality and reach

- **`askdare eval`:** regression tests for answers and citations, run in CI. 👎 conversations from admin become test cases. OpenAI's own Evals go read-only on 2026-11-30. It starts from spike S8's questions and grading (`spikes/s8-retrieval/`), plus a harder set: 100 or more documents, questions across languages, multi-turn follow-ups and PDFs. S8's set showed parity between `file_search` and our own retrieval, not a margin. Decided in [ADR-0035](docs/adr/0035-eval.md), accepted 2026-11-30 with s11's evidence: JSON cases in the app's repository, run against the running app, deterministic checks gating CI and a model-graded `correct` reported until a person's grading confirms it, a 3-run baseline with per-case regressions, `--version` for prompt versions (ADR-0039). Done: `0.8-q1` the case format and the eval endpoint, then side by side `0.8-q2` the grader, `0.8-q3` the CLI, baselines and CI, and `0.8-q4` the console's Tests view and drafts from 👎.
- **Prompt versions and A/B tests** in `defineBot`: named versions of a bot's instructions, a split of new conversations by visitor, sticky per conversation, and a `version` on every report and admin record, compared in the dashboard and in `askdare eval --version` ([ADR-0039](docs/adr/0039-prompt-versions.md), accepted 2026-11-30). Done: `0.8-v1` versions and splits in `defineBot`, reports and the console; `0.8-v2` the Postgres and Upstash stores; `0.8-v3` the dashboard's filter and table; `0.8-v4` `askdare eval --version`.
- **More tools:** remote MCP tools, an `httpTool` preset, `web_search` as a fallback when `file_search` finds nothing, and approving a tool call in the chat. 0.8-x5, done: [ADR-0038](docs/adr/0038-tools.md), accepted 2026-11-30, decides: askdare as the MCP client in an add-on, `@boldare/askdare-mcp`; `httpTool` with a fixed URL template in core; web search off by default; approval answered through `POST /messages` with a sealed handle, about +200 B headless and +500 B in the React entry after b1. Done, in this order: `0.8-t1` `httpTool` with the remote-call limits and `0.8-t2` web search side by side, then `0.8-t3` approval (b1 made room), then `0.8-t4` the MCP add-on.
- **Model settings** ([ADR-0036](docs/adr/0036-model-settings.md), accepted 2026-11-30): reasoning effort and verbosity, passed through and checked per model, with no model IDs in the library. Done: `0.8-m1`.
- **Attachments in your own storage:** a file store port with an S3-compatible add-on, so attachments are sent inline and kept in your own bucket instead of OpenAI Files, closing the last "kept at OpenAI" exception (see Known gaps). 0.8-x4, done: [ADR-0037](docs/adr/0037-file-store.md), accepted 2026-11-30: bytes sent inline, not as signed URLs, only with an item store, and at most 8 files per conversation. Done: `0.8-f1` the `FileStore` port, `memoryFiles()` and its contract; `0.8-f2` `@boldare/askdare-s3`. `0.8-f3` the store in the handler: `createChatHandler({ files })` sends the files inline, deletes them with their conversation and by `sweep()`, and refuses `openaiConversations()`. Two Hygiene tasks it found: `0.8-h1`, done: a conversation in an item store keeps working after its OpenAI file expired, with a placeholder in the file's place (OpenAI answers 404 "Files [...] were not found", verified live); `0.8-h2`, done: the token estimates for images and PDF pages checked against the newest models; images now go with detail `high` and reserve 3,100 tokens, PDF pages 4,000, and `maxPdfPages` defaults to 40.
- **The console for teams** (planned 2026-11-29): roles and a public demo, in this order:
  - 0.8-x1, done: [ADR-0034](docs/adr/0034-console-roles.md), accepted 2026-11-29, roles (`viewer`, `reviewer`, `developer`, `owner`) and an optional scope to some bots, assigned in `admin.console.allow`; users and invitations stay in the app (ADR-0016), and `owner` is the super admin;
  - `0.8-a1`, done: roles and bot scope built, checked on the server for every console and dashboard action (ADR-0034, "As built in 0.8-a1");
  - `0.8-a2`, done: an owner deletes a conversation from its review, for deletion requests, with its admin records and files (ADR-0034, "As built in 0.8-a2");
  - `0.8-e1`, done: a one-click, read-only demo console on the site (`/demo-console`), a `reviewer` on made-up records in a handler of its own that never reaches the site's real conversations (ADR-0034, decision 7 and "As built in 0.8-e1");
  - `0.8-s1`, done: the site's own console opened from `/admin` with a Google account on `ADMIN_ALLOW` (`openid-client`, one cookie on `/admin`, a 5-minute identity token), no passwords and no open sign-up, as ADR-0034 leaves accounts to the app; with a1, `ADMIN_ALLOW` takes roles (`email:role:bot+bot`) and `/admin` matches the email part of each entry;
  - `npx @boldare/askdare init` can turn the console on, with a generated `ADMIN_SECRET` (a task when the CLI's next change is planned).
- **Order** (planned 2026-11-29; implementation tasks written 2026-11-30 from the accepted ADRs). Each line runs left to right; names separated by `·` run at the same time:

  ```
  First:      m1 · q1 · f1           (beside a2 · e1 · h1 · h2)
  m1 + q1 ─→ v1 ─┬─→ t1 · t2 ─→ t3 ─┬─→ t4          more tools (ADR-0038)
                 │                  └─→ f3 ← f1 + h1   attachments in your bucket (ADR-0037)
                 ├─→ v2 · v3                         versions in the stores and dashboard (ADR-0039)
                 └───────────────┐
  q1 ─→ q2 · q3 · q4 ────────────┴─→ v4              askdare eval (ADR-0035), then --version
  f1 ─→ f2                                           the S3 add-on, beside everything
  everything ─→ z1 → y1
  ```

  q2 also waits for m1 (the grader takes a bot model's settings). Every code task branches from `release/0.8` and its pull request targets it. Status on 2026-11-30: every task in the chart is merged on `release/0.8` except f3 (in progress), then z1 and y1.
  - **Decisions,** all accepted: [ADR-0034](docs/adr/0034-console-roles.md) roles (x1), [ADR-0035](docs/adr/0035-eval.md) eval (x2, with spike s11), [ADR-0036](docs/adr/0036-model-settings.md) model settings (x3), [ADR-0037](docs/adr/0037-file-store.md) file store (x4), [ADR-0038](docs/adr/0038-tools.md) tools (x5), [ADR-0039](docs/adr/0039-prompt-versions.md) prompt versions (x6). Each implementation task is written from its ADR.
  - **Room first:** b1 (done) freed space in the React entry and the headless case before approving a tool call adds to the chat: 1,595 of 34,816 bytes and 613 of 12,288 left, gzipped with CI's zlib. Approving a call (t3) took 526 and 321 of them: 1,069 and 292 bytes left (ADR-0038, "As built in 0.8-t3"). `marked` 18.3.0, taken on `release/0.8` for its two quadratic-time fixes, took 725 more of the React entry: 344 bytes left, the headless case unchanged.
  - **Hot files in 0.8,** one task at a time each:
    - `bot/define-bot.ts`: m1 (model settings) → v1 (prompt versions) → t1 · t2 (the tool presets) → f3 (`attachments.maxPerConversation`); all but f3 done;
    - `server/handler.ts`: q1 (mounting `/eval`) → v1 → t3 → f3; all but f3 done;
    - the protocol, `chat/*`, `react/headless.ts` and `i18n/texts.ts` with its locales: t3 only, approving a tool call (done).
    - Ports and add-ons touched none of them and ran beside: f1, f2, q2, q3, q4, v2, v3, v4, t4, and the console's a2 and e1.
- **Follow-ups from 0.7:**
  - **size headroom:** after 0.7 the React entry had 362 bytes left of its 34 KB and the headless case (`Root` and `useChat`) 61 of its 12 KB (gzipped with CI's zlib, which Node 24 bundles; a Homebrew Node uses macOS's zlib and measures about 140 and 25 bytes less). b1 made room: 1,595 and 613 bytes left. A 0.8 feature that reaches the chat, such as approving a tool call, still makes room first (ADR-0028, decision 3) or comes with an ADR that raises a budget;
  - the console's test questions per bot (ADR-0016), which ADR-0032 left without a configuration surface; ADR-0035 makes them `askdare eval`'s test cases;
  - a form whose submission runs a model turn, as an opt-in per form (ADR-0031 left it out of 0.7);
  - admin metrics per conversation: handoff facts per conversation, so the resolution rate isn't a daily ratio; a better "unanswered questions" signal than the citation heuristic, such as a flag for searches that found nothing; more dashboard queries, each with its Upstash backfill (ADR-0032). They feed `askdare eval`;
  - the greeting's text follows a language switch while it is shown, if someone asks for it (ADR-0033).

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

What 0.6 and 0.7 leave open, found by their tasks and reviews. Each line names where it goes; a release that takes one moves it into its own section. 0.7 closed two: transcripts kept in the admin store are deleted with their conversation (an app's own `onTranscript` copies stay the app's to delete, and the docs point to `admin.transcripts`), and `sweep()` on the handlers is the sweep helper in core, so a cron route no longer imports `openai`.

**Data that still reaches or stays at OpenAI** ([own your data](docs/own-your-data.md#what-stays-at-openai)):
- **Attachments** without a file store are stored in OpenAI Files until they expire (30 days) or the conversation is deleted, and Files isn't eligible for Zero Data Retention. With your own conversation store and a file store (`createChatHandler({ files })`, such as `s3Files()` from `@boldare/askdare-s3`), they stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI ([ADR-0037](docs/adr/0037-file-store.md), 0.8-f3). What's left: the default `openaiConversations()` still needs OpenAI Files, and the live numbers for inline files (time per turn, cache share, how the 50 MB limit counts) wait for a funded smoke run.
- **Regional endpoints: no live run yet.** `OPENAI_BASE_URL` points every askdare client at a regional endpoint, and [Deployment](docs/deployment.md#regional-openai-endpoints) says what OpenAI's EU endpoint covers (everything askdare calls except the default Conversations API). Probed on 2026-11-26 with a Global project's key: the EU host routes, but answers 401 on responses and conversations without a residency project. The full contract and smoke run still waits for a key from an EU-residency project, which needs OpenAI's sales team ([Live testing](docs/live-testing.md#against-a-regional-endpoint)). A 0.7.x patch, as soon as a key is available.
- **No model request without OpenAI** until another provider path exists. 0.9 ([ADR-0026](docs/adr/0026-provider-path.md)).

**Release and CI:**
- **Auto-merge is off in the repository.** A note for the maintainer, not a task: pull requests are merged by hand until the maintainer changes the setting.

**Stores that survive a deploy:**
- `doctor` warns about an in-memory admin store in production, but not about in-memory rate limits or an in-memory turn log, which reset on every deploy and differ per instance. A check for each store `createChatHandler` falls back to in memory. 0.8.
- Rotating `CHAT_SECRET` changes visitor pseudonyms and invalidates sealed references, so the dashboard counts returning visitors as new and old review links stop opening; records stay. Document how to rotate, and decide whether pseudonyms get a key of their own that outlives a rotation (an ADR if so). 0.8 for the docs, the key split if someone needs it.
- Exporting or backing up admin records (the dashboard's history) is left to the store's own backups (Postgres, or Upstash's paid plans). Later, on request.

**Smaller items:**
- A message sent at the moment a compaction is stored gets a "please wait" error (documented in [ADR-0029](docs/adr/0029-compaction-for-item-stores.md)). Later.
- A note that `POST /handoff` or `POST /forms` appends while a turn on an item store is still running can make that turn's next append conflict, and the visitor sees "conversation busy" (ADR-0030, "As built"). 0.8.
- No browser event when a handoff is requested or a form is sent: the headless budget had no room for the 78 bytes. Later, if analytics asks for them.
- The console's playground doesn't show a turn's usage, which reaches `onUsage` only after the stream closes. Later.
- The console's playground never offers the `handoff` and `show_form` tools: its turns don't pass them to the model, so a bot's handoff and forms can't be tried there. 0.7.x.
- The dashboard (`@boldare/askdare-admin`) formats numbers in the browser's locale inside an English UI, so a Polish browser shows decimal commas. 0.7.x.
- The launcher greeting and the unread badge were checked with VoiceOver on macOS only, not NVDA or VoiceOver on iOS. 0.7.x, before the next greeting change.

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
