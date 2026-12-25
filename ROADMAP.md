# Roadmap

Where askdare is going, release by release. This file holds the direction only:
- **Decisions** that are expensive to reverse are [Architecture Decision Records](docs/adr/README.md).
- **Tasks and their status** live in [`tasks/`](tasks/README.md), one file per task.

A change to what a release contains comes as a pull request to this file.

## Direction

askdare is the website chatbot a team owns in code: self-hosted in their Next.js app, safe for anonymous visitors, compliant with AI transparency and accessibility rules out of the box, with the features buyers expect from hosted support bots (handoff, leads, analytics) and no fee per resolved conversation.

- **What we don't compete on:** chat UI primitives. AI SDK, AI Elements and assistant-ui own that space; askdare interoperates with them instead (0.9, [ADR-0043](docs/adr/0043-ai-sdk-and-ag-ui-adapters.md)).
- **How releases are cut:** each minor tells one story. Breaking changes stay allowed in 0.x ([ADR-0006](docs/adr/0006-support-matrix-and-versioning.md)), and 1.0 comes when the API review is done, not on a date (see "1.0: stable").
- **The production path:** your own conversation store, with nothing kept at the model provider ([ADR-0024](docs/adr/0024-conversation-store.md)), is the setup we recommend for production before 1.0. The starter, which has no database, stays on OpenAI Conversations (the maintainer, 2026-12-11).
- **Where it goes after 0.9:** planned with the maintainer on 2026-12-11 from an audit of this roadmap against the market. Open models (0.10), then trust (0.11), knowledge that keeps up (0.12), the quality loop (0.13), procedures (0.14), every surface (0.15) and people in the loop (0.16), then 1.0. The studio runs beside them as its own track.
- **Optional features are settings:** anything that extends askdare and that one site wants and another doesn't comes as a setting the site turns on, off or changes, never as fixed behavior. It ships with a sensible default, and the docs say what the default is and why. A feature that changes what visitors see or what data leaves the site (consent, analytics, e-mail, stored values) states its default in its ADR (the maintainer, 2026-12-11).
- **How decisions change:** an accepted ADR is never rewritten. A new ADR supersedes or extends it and says why.

## Released

- **0.2.0, the chat inside your page:** the headless React API and inline chat (ADR-0011), `add ui`, answer ratings, `onUsage` and the OpenTelemetry add-on (ADR-0012), browser events (ADR-0013).
- **0.3.0, talk in more ways:** one-click deploy for Vercel, reply options (ADR-0015), runtime language step 1 (ADR-0014).
- **0.4.0, settle in:** texts per language and switching language in place (ADR-0014), tool cards with `toolRenderers` (ADR-0017), your own page in the widget's iframe with `embedPath` and `EmbedRoot` (ADR-0018).
- **0.5.0, compliance-ready:** the AI notice everywhere with the `Disclosure` primitive, WCAG 2.2 AA with a conformance statement, opt-in moderation and guardrails (ADR-0019, ADR-0022), an optional Turnstile human check and `limits.requireSharedStore` (ADR-0023), built-in Czech, German, Spanish, French and Italian, a compliance guide, and the public API clean-up: `BotHandle`, exported `ERROR_CODES`, Node.js 26 (ADR-0020, ADR-0021). Also the 0.4.x hygiene: error logs without visitor text, faster streaming Markdown, `doctor` warning about model shutdown dates, and a clear error for context overflow.

- **0.6.0, own your data:** a `ConversationStore` port with OpenAI Conversations as the default, `memoryConversations()` and the Postgres add-on `@boldare/askdare-postgres`, so turns replay with `store: false` and zero-data-retention setups work (ADR-0024); a retrieval port with pgvector behind the `search_knowledge` tool and `askdare kb sync` to either index (ADR-0025); both split out of `ModelGateway` (ADR-0026); history paged beyond 100 items; resuming an answer after a dropped connection, with the Upstash turn log (ADR-0027); opt-in compaction for your own store (ADR-0029); the `onTranscript` hook (ADR-0016).
- **0.7.0, support-grade** (2026-11-29, with `@boldare/askdare-admin` 0.1.0, `@boldare/askdare-postgres` 0.2.0, `@boldare/askdare-upstash` 0.3.0 and `@boldare/askdare-otel` 0.1.5): handoff to a person with `onHandoff`, `webhookHandoff` and `emailHandoff` (ADR-0030); forms and leads with `defineForm` and `onLead` (ADR-0031); the admin console, the `AdminStore` port with memory, Postgres and Upstash stores, `sweep()` and the dashboard add-on (ADR-0032), redesigned in askdare's look before the release; a greeting next to the launcher and an unread badge, in a smaller loader that works under Trusted Types (ADR-0033). Checked live before it shipped: the Upstash stores against Upstash, `handoff` and `show_form` against the OpenAI API, the console end to end, and the greeting with VoiceOver on macOS (not NVDA or iOS). Left for later, with a release each: live chat and stopping the bot after a handoff (0.9); a form that triggers an answer, finer admin metrics and the greeting following a language switch (0.8); lead values in the admin store (0.9, only if ADR-0031 is revisited); email adapters, prefilled fields and bot-defined handoff reasons (Later).
- **0.8.0, quality and reach** (2026-12-02, with `@boldare/askdare-s3` 0.1.0 and `@boldare/askdare-mcp` 0.1.0, new, `@boldare/askdare-admin` 0.2.0, `@boldare/askdare-postgres` 0.3.0, `@boldare/askdare-upstash` 0.4.0 and `@boldare/askdare-otel` 0.2.0): `askdare eval`, regression tests for answers with a baseline, a grader and the console's Tests view (ADR-0035); prompt versions and A/B tests (ADR-0039); `httpTool`, web search as a fallback, approving a tool call in the chat and the MCP add-on (ADR-0038); reasoning effort and verbosity (ADR-0036); attachments in your own bucket with the file store and the S3 add-on (ADR-0037); roles and a bot scope in the console, deleting a conversation from it, and a public demo console (ADR-0034). Checked live before it shipped (2026-12-01, `gpt-6-luna`, about 0.17 USD): model settings on every step, on compaction and in `doctor`; the eval grader and a run of the site's set at Flex; web search with `max_tool_calls`; approval with OpenAI's conversation store; inline files over ten turns and OpenAI's 50 MB limit (it counts decoded bytes); the MCP add-on against DeepWiki's MCP server with a real model. The checks found two bugs, fixed before the release: a default OpenAI conversation failing once one of its files expired, and `askdare eval` stopping when Flex had no capacity. Not run live: `@boldare/askdare-s3` against AWS S3 and R2 and the Upstash admin store's versions against Upstash (the maintainer's decision; CI runs both against MinIO and Redis behind the REST proxy), a Flex 429 and a model without Flex, and the site's 3-run eval baseline, which waits for the docs bot's vector store to be re-synced. Left for later: `npx @boldare/askdare init` turning the console on, a form whose submission runs a model turn, admin metrics per conversation and the greeting following a language switch (Later).

## 0.6.x: patches

What the 0.6 review left open and fit in a patch, from "Known gaps" below, done in parallel before the 0.7 tasks and merged into `main`: h1, resume after sign-in (#192); h2, no rating for a replaced answer (#196); h3, `doctor`'s store timeout (#193); h4, an index for the Postgres compaction lookup (#190); h5, regional endpoints documented (#194); h6, the chat-client half of h1: the live stream no longer hands back an anonymous resume token after sign-in (#201). They shipped as 0.6.1 on 2026-11-27. One piece stays open in "Known gaps": a contract run against the EU endpoint, which needs a key from an EU-residency project.

## 0.7.x: showing the admin console

The console works only for whoever runs askdare, so a visitor to the site can't see it, and a developer has to read the whole guide before trying it. Two docs tasks, in parallel, now that the console redesign (#226) shipped in 0.7.0:
- `0.7-d2`, done: screenshots of every view in `docs/admin.md`, a 31-second video on the site's console card and in the README, and the dashboard on its card, recorded with `tools/recording/` (`record:console`, then `edit:console`) on the e2e mock;
- `0.7-d3`, done: ["Try it locally"](docs/admin.md#try-it-locally), the console on your own machine in two minutes, linked from getting started and the site.

## 0.8.x: patches

What the 0.8 release left open and fits in a patch, from "Known gaps" below, planned on 2026-12-02. Each lands on `main` with `--no-ff`, ships as it is ready, and reaches `release/0.9` by a merge of `main`. All five can run side by side:
- `p1` (done): `doctor` warns about every in-memory store in production (the turn log, the memory conversation, file and admin stores; rate limits already have their warning). It changes a few lines of `server/handler.ts`, so it lands before 0.9's r1a or h1 starts;
- `p2` (done, 2026-12-04): what rotating `CHAT_SECRET` changes besides sessions (pseudonyms, prompt experiments, console sessions, `doctor` and `eval`) in [Privacy](docs/privacy.md#rotating-secrets), with a checklist in [Going public](docs/going-public.md#rotating-the-chat-secret);
- `p3` (done, 2026-12-04): `askdare eval`'s estimate raised to what the release's live run spent: 8,000 tokens per turn without a baseline, re-runs counted for a quarter of the cases, and the refusal prints its parts (ADR-0035, "As built in 0.8-q3");
- `p4`, done: a turn on an item store no longer fails as "busy" when a handoff or form note lands while it streams;
- `p5` (done, 2026-12-04): an answer from a vector store keeps its sources when the model called another tool (an MCP tool, say) between the search and the answer. OpenAI's answer step comes without `file_citation` annotations, so askdare lists the files the turn's earlier searches returned, live and in history.

Two lines of "Known gaps" that looked like patches aren't: a text for web search and web search fees in the admin records both change the public API, so they are 0.9's c1 and w1.

## 0.9: examples on live data

Planned 2026-12-01. The demo shows Brightloop's FAQ, and the docs' tool examples (`shop.example.com`) can't be run, so tools, tool cards and reply options are the least visible part of askdare. Brightloop stays the product demo; beside it come one live bot on public APIs, recipes for real use cases, and examples of 0.8's tools. The site doesn't grow in bots: Mission Control replaces the `own-page` bot, the travel desk is a recipe rather than a bot, and once themes switch at runtime (0.9) the five theme bots become one, leaving three (`demo`, `space`, `docs`). Pokémon and other franchises were considered and rejected (their images and names aren't licensed for a company site), and so was Open-Meteo's free tier (non-commercial only).
- `d1` (done, 2026-12-02): the public APIs' terms, keys, limits and credits checked and written down in [`site/README.md`](site/README.md#third-party-apis-of-the-examples), with the maintainer;
- `d2` (done, 2026-12-04): Mission Control, a space bot on wheretheiss.at, Launch Library 2 and NASA's picture of the day, with cards, reply options, attachments and a lead form, on [`/examples/space`](site/examples/space/), in place of the `own-page` bot;
- `d3` (done, 2026-12-04): an [Examples](docs/examples.md) section in the docs, a recipe per use case (order status for a signed-in customer, booking, a product page, handoff to Slack and leads to a CRM, analytics, a travel desk with MET Norway's weather and OpenHolidays), with code the site's build compiles;
- `d5` (done, 2026-12-19): [`examples/mission-control`](examples/mission-control/) to clone with `create-next-app --example`;
- 0.8's tools on Mission Control and the docs bot: `d6` (done, 2026-12-19) `httpTool` before and after, in the docs, beside Mission Control's tool; `d7` (done, 2026-12-19) approving a launch watchlist; `d8` (done, 2026-12-02) the docs bot reading askdare's code through DeepWiki's public MCP server, which 0.8's live checks already used.

They touch only `site/`, `docs/` and `examples/`, use released features and land on `main`:

```
d1 ─→ d2 ─┬─→ d5 · d6 · d7
          d3 beside them, its travel desk recipe after d1
```

## 0.9: more ways in

Planned on 2026-12-02, scope settled with the maintainer: OpenRouter as the one new provider, adapters for both AI SDK UI and AG-UI, live chat with Slack and one-way handoff to HubSpot and Zendesk, themes switched at runtime, and `askdare eval` skipping unchanged cases. The examples above run beside it on `main`. What it contains:
- **Themes switched at runtime** ([ADR-0041](docs/adr/0041-runtime-themes.md), accepted 2026-12-02): one bot with up to eight looks besides its own (`widget.themes`), switched with `askdare('configure', { theme, colorScheme })` or the `theme` prop of `Theme` and `DefaultChat`, in place, while the session, the conversation and an answer under way go on, so a site's own dark-mode switch can drive the widget and one assistant can wear several brands. A look is visual only; texts stay the bot's. Measured on a prototype: the loader +141 bytes, the React entry +140, the headless case +45, all within budget. `r1a` (done, 2026-12-19), the server part (`bot/define-bot.ts`, `server/handler.ts`, `protocol/launcher.ts`); then `r1b` (done, 2026-12-19), React with the iframe and `EmbedRoot` (no hot files), and `r1c` (done, 2026-12-19), the loader, side by side; then `r2` (done, 2026-12-22), the site's five theme bots as one `demo` bot whose dock switches the look without a reload.
- **A second provider path** ([ADR-0026](docs/adr/0026-provider-path.md)): OpenRouter as a stateless profile of the existing OpenAI gateway, on 0.6's own store and retrieval, for verified models only, listed in the docs. `x2` decided what an app writes in ADR-0042, with S6b's probes re-run on today's models, and `o1` built it. Both are done (2026-12-24), and the probes passed that day on Claude Haiku 5.5, Claude Sonnet 5.6 and GLM 5.3; OpenRouter's Responses API is still a beta.
- **Interop with AI SDK UI and AG-UI:** `x3` (done, 2026-12-04) decided in [ADR-0043](docs/adr/0043-ai-sdk-and-ag-ui-adapters.md) where the translation lives and mapped every feature: adapters in the browser over askdare's own protocol, built on core's `ChatClient` bundled through a private package, so no Core task and no hot file. Then `i1` (done, 2026-12-15), `@boldare/askdare-ai-sdk` (a `ChatTransport`), and `i2` (done, 2026-12-16), `@boldare/askdare-ag-ui` (an AG-UI agent), side by side.
- **Live chat and handoff adapters** ([ADR-0044](docs/adr/0044-live-chat.md), accepted 2026-12-04): after a handoff, a person writes in the chat from a Slack thread while the bot stays silent (`waiting`, `live`, then `ended` or `missed`). The person's replies are stored in the conversation, and the chat polls `POST /live` for them while the page is visible. Each reply reaches the page as `message.received` with `from: 'person'`, so the badge counts it. A `LiveChannel` port finds conversations through a sealed reference. Measured on a prototype: React entry +337 bytes, headless +277, loader +5. Then `h1` (done, 2026-12-19), live chat on the server; `h2` (done, 2026-12-20), live chat in the chat; `h3` (done, 2026-12-20), `@boldare/askdare-slack`, with live chat in a thread; `h4` (done, 2026-12-14) and `h5` (done, 2026-12-15), `@boldare/askdare-hubspot` (a service key) and `@boldare/askdare-zendesk` (OAuth client credentials, since API tokens end on 2027-04-30), tickets, one-way. Two-way HubSpot and Zendesk need their paid tiers (Custom Channels on Sales or Service Hub Enterprise, Sunshine Conversations from Suite Professional) and are under Later.
- **`askdare eval` skips unchanged cases** (`e1` (done, 2026-12-14)): a server-side fingerprint per bot and prompt version (instructions, model and settings, tools, knowledge, core's version, the grader) kept in the baseline, so a candidate run reuses the result of every case nothing has changed for; `--all` runs everything. It amends ADR-0035.
- **Smaller, from "Known gaps":** `c1` (done, 2026-12-04, #314), "Searching the web…" instead of "Using web_search…"; `w1` (done, 2026-12-04, #315), web search fees in the admin records and the dashboard.
- **The MCP add-on, from 0.9-d8:** `a1` (done, 2026-12-14), `mcpTools` fixing an argument to a value the model can't change, and no duplicated `structuredContent` in a tool's output. Add-ons lane (`packages/askdare-mcp`), beside Core.
- **Room in the chat first** (`b1` (done, 2026-12-14)): 344 bytes are left in the React entry and 292 in the headless case. b1 frees at least 350 bytes in the entry and 200 in the headless case for live chat, with the same behavior, before h2 lands (ADR-0044 decision 7, ADR-0028). ADR-0041's React part fits without that room (about 204 and 247 bytes left after it, by CI's zlib), but r1b still runs after b1, which changes the same files. If b1 can't reach the target, a budget raise needs its own ADR; a lazy live chat chunk was measured larger on first load and is no way out. OpenRouter, eval and the interop add-ons add nothing to the React entry; the loader (348 bytes left) is r1c's alone, since the badge already counts `message.received`.
- **Size budgets with headroom** ([ADR-0049](docs/adr/0049-size-budgets.md), accepted 2026-12-20, after h2 stopped 112 B over the headless budget): the loader's budget stays hard; every other budget is the size plus 1 KiB, raised in the pull request that needs it and reset by each release's z1. No more room-making tasks before a feature.

Added on 2026-12-11, when the plan after 0.9 was settled:
- **AI Act Article 50 transparency** (`x5` (done, 2026-12-22), then `t1` (done, 2026-12-22)). Every answer carries a machine-readable mark that it was generated by AI (Article 50(2)), on by default, and one setting turns it off. When a visitor asks whether they are talking to a person, the bot says honestly that it is an AI; a second setting turns that off. It was meant as a 0.8.x patch, but a setting is public API and the mark changes the protocol, so it is a 0.9 task. [ADR-0045](docs/adr/0045-ai-transparency.md) (accepted 2026-12-22) decides its shape: `ai: true` in the protocol, an `ai-disclosure` attribute on the answer, and a rule in the bot's instructions rather than a fixed answer. About +40 bytes in the React entry, none in the loader.
- **helping.io beside OpenRouter** ([issue #323](https://github.com/boldare/askdare/issues/323)). helping.io's founder ran S6b's probes against its two endpoints, and `x2` read that report; our own run still waits for a helping.io key:
  - it re-runs the probes against helping.io's stateless endpoint in the same run;
  - it checks the vendor;
  - ADR-0042 designs a general Open Responses profile with OpenRouter as its preset, so a second endpoint needs no code of its own.

  helping.io joins the docs' verified list in 0.10 if it passes. Its stateful endpoint is a question for 0.10's x1.
- **Your own store as the production path in the docs** (`d9` (done, 2026-12-14)): docs only, so it lands on `main` beside the examples.

Not in 0.9: verifying Hugging Face and local servers, and native adapters (both 0.10); handoff and lead records in the admin store (Later).

### The 0.9 order

Decisions first, all at once. Each blocked task's brief is written from its decision's recommendation, and the decision's pull request updates it to what was accepted. A task starts when everything before its arrow is merged; tasks on one line run side by side.

```text
Ready now:  y1                                       (everything else is done)
Core:       r1a → h1 → h2                            define-bot.ts, handler.ts: one at a time
            c1 → b1 → r1b → h2                       chat/* and React: one at a time
            e1 before h1                             (protocol/eval.ts, then protocol/*)
r1a ──────→ r1b · r1c                                r1c: Loader lane, beside r1b
r1b + r1c → r2                                       the site's
x3 ───────→ i1 · i2                                  Add-ons
x4 ───────→ h4 · h5                                  Add-ons, one-way tickets
x4 + h1 ──→ h3                                       Slack
x4 + b1 ──→ h2 (after h1)
a1 beside everything                                 Add-ons (from d8)
x5 + h2 ──→ t1                                       Core: protocol/*, chat/*, after live chat
everything → z1 → y1
```

- **Hot files in 0.9:** `bot/define-bot.ts` and `server/handler.ts` take r1a and then h1, never both at once; `protocol/*` takes e1's `protocol/eval.ts` (the CLI's internal request) and r1a's `protocol/launcher.ts` with `docs/protocol.md`, side by side since they share no file, and then h1; `chat/*` and `i18n/*` take c1, then b1, then h2, and r1b's `chat/host-bridge.ts`, which no other 0.9 task changes, goes between b1 and h2; `react/headless.ts` takes b1, then h2 (r1b doesn't change it); `embed/loader.ts` takes only r1c. 0.8.x-p1 changes `server/handler.ts` on `main` and reaches `release/0.9` before r1a or h1 starts. t1 comes last on `protocol/*` and `chat/*`, after h2.
- **How ADR-0041 changed this order:** the plan had r1 as one task after b1. ADR-0041 split it: r1a touches neither `chat/*` nor React, so it doesn't wait for c1 or b1 and starts as soon as `release/0.9` has p1, before h1. Only r1b runs after b1, which changes the same React files.
- **The critical path** is x4 → h1 → h2 → t1 → z1, through Core, with b1 and r1b before h2. Ports and add-ons (o1, i1, i2, h3 to h5, w1, a1) don't wait on Core. The last two tasks: `z1` (done, 2026-12-24) was the API review, ADR-0006 and the budgets, and [`y1`](tasks/0.9-y1-release.md) (the release) is next.
- **Where t1 goes:** its mark rides on the protocol, and the widget shows it in `chat/*`. So it comes after h2, the last 0.9 task on both, as one task (ADR-0045 decision 7).
- **ADR numbers:** 0041 is x1's, 0042 x2's, 0043 x3's, 0044 x4's, 0045 x5's. Reserved beyond 0.9: 0046 for the studio's x1, 0047 for 0.10's x1. 0048 is proposed for 0.15's agent surfaces.

**Branch.** 0.9's code lands on `release/0.9`, created from `main` on 2026-12-04, when c1 and w1 started. Decisions, docs, the examples and the 0.8.x patches land on `main`, and `main` is merged into `release/0.9` after each patch. y1 merges it into `main`.

## 0.10: open models

Planned on 2026-12-11 with the maintainer, as a story. Its decision `x1` is done (2026-12-24): [ADR-0047](docs/adr/0047-native-adapters-and-state.md). It covers:
- **Claude through Anthropic directly:** `@boldare/askdare-anthropic` on Anthropic's official SDK. It meets ADR-0026's conditions and builds on spike S6a's findings:
  - a public port for one model call, `ModelAdapter`, with the turn loop in core (ADR-0047 decision 1);
  - an item store that keeps native content, and its own retrieval;
  - `suggest_replies` before the answer, about 1.7 s on turns with reply options;
  - no voice or moderation from Anthropic.

  It moves here from Later because a studio client with its own Anthropic contract shouldn't go through an intermediary.
- **A provider and a key per bot,** chosen by a resolver registered in code, instead of one provider per handler. The studio needs this for each client's own keys and models.
- **Model state kept at a provider:** decided against (ADR-0047 decision 11). A bot that isn't on OpenAI's default runs on your own store.
- **A longer verified list:** helping.io, if x2's checks pass, then Hugging Face and a local server (Ollama or similar). Each gets S6b's probes re-run, for about 5 USD per provider, and a live run in the release gate.
- **Auxiliary services from another profile:** transcription, moderation and web search are OpenAI's today and switch off on another profile. A bot on Claude can take them from an OpenAI profile instead.
- **A fallback model** on an outage or a 429, set in the server's configuration.
- **Leaving OpenAI's state:**
  - `askdare migrate` moves conversations from OpenAI Conversations into your own store;
  - a recipe for keeping data in the EU (OpenAI's EU endpoint, Azure, a local model).

- **Live chat answered from the admin console** ([ADR-0055](docs/adr/0055-live-chat-from-the-console.md), moved here from 0.16 on 2026-12-25): a Live view with waiting chats, replies, a notice to the team and a longer session, for teams without Slack or beside it. Tasks j1 to j7.

### The 0.10 order

Tasks on one line run side by side, once everything before their arrow is merged into `release/0.10`. Their briefs are written from ADR-0047, whose decision 9 lists them.

```text
Done:           g1 · p1 · the spike of ADR-0047 decision 9 (S15, 2026-12-25)
Now:            g2 · g3
g1 ───────────→ g2                      a provider and key per bot (handler.ts)
g1 + spike ───→ g3 → g4                 native items, then the public port
g2 ───────────→ g7                      voice and moderation from a named provider (handler.ts)
g2 + g4 ──────→ g5 → g6                 @boldare/askdare-anthropic, then its files, knowledge and grader
g5 + g7 ──────→ g8                      a fallback model (handler.ts); may slip to a later release
g6 + g7 ──────→ d1                      docs and the threat model
```

- `g1` moves the turn loop from `openai/turn.ts` to core with no change in behavior. Until it lands, no other task changes that file.
- `p1` is an optional price for cache writes in the dashboard.
- `askdare migrate` ([ADR-0051](docs/adr/0051-migrate-conversations.md), accepted; brief `tasks/0.10-m1-migrate.md`) and the EU recipe (`tasks/0.10-e1-eu-recipe.md`) are decided and ready, and the longer verified list needs keys. None of them waits for the tasks above.

**Branch.** 0.10's code lands on `release/0.10`, created from `release/0.9` on 2026-12-24. `release/0.9`, and `main` after 0.9 ships, are merged into it.

## After 0.10, in this order

Settled on 2026-12-11. Each release tells one story, and its tasks are written when it is next. Its decisions get task files one release ahead.
- **0.11, trust:**
  - a commitments guard: promises about prices, refunds and rules go to a fixed answer or to a person;
  - scope against use as a free LLM proxy: a topic scope, a token cap per conversation, anomaly detection, and the session bound to Turnstile and the origin;
  - retrieved, tool and MCP content marked as untrusted ("spotlighting"), a tool allowlist per bot, and pinned MCP servers;
  - a red-team set for `askdare eval`, mapped to OWASP's LLM and Agentic Top 10;
  - an evidence record per turn (the prompt version, sources, model and settings), with an export that shows tampering;
  - personal data redacted in stored transcripts;
  - consent before the chat, as a setting per bot. Off by default. Turned on, it uses defaults that work as they are: built-in texts in the seven languages, consent required before the first message (`consent_required` from the server), a record kept with the conversation and shown in its review, and a new request when a new version of the text is published. The site can change each part: the text and its versions, when it is asked (before the first message or before the first form), whether a new version asks again, and whether the record is kept. It needs an ADR, since it amends ADR-0019 and ADR-0031;
  - chat events and consent to analytics, as a setting: by default events go out as they do today; a site can hold them until the page reports consent, and choose which events wait. A recipe for common cookie banners;
  - "never trapped": a way to a person always in view, detection of loops and frustration, and a fallback when no one is available;
  - a statement against EN 301 549 v4.1.1.
- **0.12, knowledge that keeps up:**
  - sources by URL, sitemap and crawl;
  - importing a help center (Zendesk, Intercom);
  - Notion and Confluence as add-ons;
  - resyncing on a schedule, with a diff;
  - PDF, DOCX and PPTX on your own index (ADR-0025);
  - better search on your own index, both as settings of the index: reranking of the fused results by a small model (off by default), and the full-text language (`simple` by default, as today, or the documents' language) (ADR-0025 decision 4 left both out);
  - retrieval tests that need no API key: frozen query embeddings and, for each question, the chunks it must find, run in CI on every pull request (an amendment to ADR-0035);
  - searching before the turn without a tool, and an in-process index for small sites.
- **0.13, the quality loop:**
  - QA of every conversation with the eval grader against criteria written in prose, sampled and capped in cost;
  - topics and content gaps clustered from your own store, each with a fix proposed as a pull request to `knowledge/` or as a new eval case;
  - resolution facts per conversation (confirmed or assumed, a return within N days, the cost of a conversation and of a resolution);
  - simulated visitors with personas as a regression test;
  - a GitHub Action that gates pull requests on `askdare eval`;
  - promoting a prompt version from an A/B test, with a significance test and a gradual share of traffic.
- **0.14, procedures and durable actions:**
  - `defineProcedure`, with steps, conditions, deterministic steps in code, approval points and tools per step, compiled to instructions and a tool policy;
  - actions bound to the app's signed-in user;
  - forms on a rule, as settings per form, not only when the model picks one: a form shown after the visitor's Nth message, before the bot answers further, and a form whose submission runs a model turn (from Later). Both off by default; both amend ADR-0031;
  - durable conversations: approvals and tool calls that wait hours or days, then resume in the same thread.
- **0.15, every surface:** one bot definition with one policy everywhere:
  - the bot as an MCP server, over stateless Streamable HTTP, offering knowledge search and allowlisted actions under the same budgets, approvals and audit (never the chat endpoint itself);
  - MCP Apps: the widget as a `ui://` host, and `toolRenderers` that also render in ChatGPT and Claude;
  - WebMCP from the loader, behind a flag;
  - analytics and limits for agent traffic, apart from people's.

  0.9's AI SDK and AG-UI adapters are its first part. The MCP server, WebMCP and the limits for agent traffic are proposed in [ADR-0048](docs/adr/0048-agents-as-visitors.md), which waits on spike s14; MCP Apps get their own ADR.
- **0.16, people in the loop:**
  - Chatwoot as a bridge, then live chat with HubSpot and Zendesk;
  - leads that aren't lost: an opt-in outbox that retries an `onLead` that throws and keeps what still fails, encrypted and for a set period, for a replay from the console. It needs an ADR, since ADR-0031 says askdare stores no form values;
  - leads to HubSpot through its Forms API in `@boldare/askdare-hubspot`, beside 0.9's tickets. Whether the visitor's consent and HubSpot's tracking cookie are sent is a setting; by default the cookie goes only after consent;
  - a confirmation e-mail to the visitor after a lead, off by default, with its text and its limits per mailbox, conversation and day as settings, and e-mail adapters (Microsoft Graph, Resend, Postmark) that `emailHandoff` uses too (from Later);
  - business hours and an offline mode;
  - three live chat settings, each off by default, suggested after the first Slack test on 2026-12-21:
    - the whole conversation for the person when a live chat starts, from its first message. Today the request keeps within 4,000 characters and leaves the oldest messages out (ADR-0044); with this setting, the rest follows in the thread. It sends more personal data to Slack, so the bot's content level still applies;
    - a thread for every conversation, opened when it starts and kept in step with the chat, where a person takes the conversation over by writing in it: a handoff the visitor didn't ask for, after which the bot is silent and the chat shows that a person joined. It needs an ADR, since it sends every conversation to Slack, adds Slack calls per message and changes ADR-0044's rule that only a request counts;
    - live chat offered only while chosen people are available in Slack (`users.getPresence`, with the `users:read` scope that names already need, cached briefly). When no one is, the chat offers what it offers without live chat (the form or e-mail), as the offline mode does;
  - notes and a status per conversation;
  - a record of who opened which transcript.

### The 0.11 order so far

Task files exist for consent (`c1` to `c6`, `e1`, [ADR-0050](docs/adr/0050-consent-settings.md), accepted) and for the guards (`g0` to `g7`, [ADR-0052](docs/adr/0052-commitments-guard.md) and [ADR-0053](docs/adr/0053-scope-and-abuse.md), both accepted). The rest of 0.11 gets its files when the release is next.

| Step | Hot files on the server (`bot/define-bot.ts`, `server/handler.ts`, `protocol/*`, `i18n/*`) | Hot files in the chat (`chat/*`, `react/headless.ts`) | No hot file |
|---|---|---|---|
| 1 | `c1` | | `g0`, `g1` |
| 2 | `g7`, then `g4` | `c2` | `c5`, `c6` |
| 3 | `c3` (also `chat/store.ts`) | (`c3`) | `c4` |
| 4 | `e1` (also `embed/loader.ts`), then `g2` | | |
| 5 | `g5` | `g3` | |
| 6 | `g6` | | |

- **One task at a time per column,** and `c3` takes both. Consent goes first: if `c2` is done before `g4` has started, `c3` goes next and `g4` follows it.
- **`g1` and `c1` both change `limits/limits.ts`,** in different functions. The second one rebases.
- **"Never trapped"** reuses the button `g3` adds under a message, so it comes after `g3`.

## The studio: bots managed in a database (own track)

An opt-in package, `@boldare/askdare-studio`, released on its own from 0.1.0. It keeps bots, console users, roles and an audit log in the app's own database, edited in the console. Code still decides which tools, knowledge, models and budget ceilings a bot may use. Core stays database-free and gains one port. Decided in [ADR-0040](docs/adr/0040-studio.md), accepted on 2026-12-24 after s12.

Scheduled on 2026-12-11: the track runs from now, beside the core releases. It is an overlay, not a rebuild. An app built only in code installs nothing new and pays nothing in bytes, and a bot moves both ways: import one from code, or export one from the studio as a `defineBot` snippet. The maintainer's decisions of 2026-12-04, which the studio's x1 writes down:
- **Clients exist only in the studio.** Each maps onto what core already has per bot: bot IDs in the client's space (`acme/support`), embed origins, limits and daily budgets, and console roles scoped to bots (ADR-0034). Core never learns about clients.
- **One shared database,** with a `tenant_id` on every row and Postgres Row Level Security.
- **Each client's own keys, providers and models.** Keys are stored with envelope encryption (the master key in the environment) and handed to core by a resolver registered in code. Code registers the allowed providers (0.10's profiles), and the studio picks a provider, model and key per client or bot.
- **Users, roles and configuration management in the studio:** drafts, publish, rollback, invitations and the audit log, with roles limited to a client's space.

In this order:
- **s12**, an audit and then a spike. **Done:** see its [audit](spikes/s12-studio/AUDIT.md) and [findings](spikes/s12-studio/FINDINGS.md). The maintainer's decision of 2026-12-24: the port, then studio 0.1. Clients (0.2) wait for an identity secret per client, a shared budget and 0.10's provider key per bot. The audit comes first and covers:
  - everything that assumes bots are fixed code: the handler's startup checks, `server/handler.ts`'s bot map, `getChatConfig` and `getEmbedConfig`, `embedPath` in `proxy.ts`, the console, `doctor`, limits and the loader;
  - each `BotDefinition` field: database, registry by name, or code only;
  - state keyed by bot (sealed grants, budgets, admin records, resume, prompt versions) across a new revision, a deleted bot and a recreated one;
  - whether "a client is a group of bots" holds in each of those places;
  - the threat model for a console account that rewrites a bot;
  - the public API the port needs (ADR-0006);
  - conflicts with the 0.9 and 0.10 work;
  - prior art (prompt management tools, bot builders, edge config).

  The spike then prototypes only what the audit ranks as risky, on a branch that is never merged. It measures the cache's latency, publishing during a live conversation, a database outage, and access through a function form of `allow`. `FINDINGS.md` gives evidence for each open question and a go or no-go for the port.
- [**x1**](tasks/studio-x1-clients-adr.md), ADR-0046: clients in the studio. It extends ADR-0040 with the decisions above, plus embed origins per client from the database within what code allows, as a new case in the threat model.
- **The bot source port in core,** in the first core minor after 0.9, before 1.0 freezes the API: [p1](tasks/studio-p1-bot-source.md), the source, then [p2](tasks/studio-p2-console-access.md), `allow` as a function. Both change hot files, so neither starts before 0.9 is on `main`. 0.10 adds the provider and key per bot.
- **studio 0.1.0:** instructions, texts, greeting, model and settings, limits and an off switch per bot; drafts, publish and rollback as prompt versions (ADR-0039); users, invitations and roles (ADR-0034's four); the audit log; memory and Postgres stores. It has one default space, with a data model ready for clients.
- **studio 0.2, for agencies:**
  - a space per client, with invitations and roles limited to that space;
  - cost and usage per client, with an export for re-invoicing;
  - limits per client;
  - bot templates for setting up a new client.
- **studio 0.3, white-label:**
  - the console's logo, colors and domain per agency;
  - embed domains per client;
  - each client's own provider key;
  - uploading documents to a client's knowledge (after 0.12).
- **Later, a task each:** tools picked from code's registry, experiments in the UI, eval and QA per client (after 0.13), the evidence record per client (after 0.11), Upstash if asked.

## 1.0: stable

An API review like 0.5's, aiming well below the 4,025 lines the API snapshot had at 0.8.0. Then the freeze, a support policy, and codemods with a migration guide from 0.x. We cut 1.0 once the review is done and two minors have shipped without breaking the API. It doesn't wait for teams in production (the maintainer, 2026-12-11).

## After 1.0

- Other channels (Slack, Teams, WhatsApp) through a chat SDK's adapters, as an add-on.
- Real-time voice as an add-on, with no telephony of our own.
- More native adapters when someone needs them: Gemini, and Claude through Bedrock or Vertex for EU regions, each after a spike like S6a.
- Product cards that hand off to checkout (UCP or ACP), as an add-on for e-commerce.
- An Agent Card (A2A); right-to-left layouts.

## Known gaps

What 0.6, 0.7 and 0.8 leave open, found by their tasks and reviews. Each line names where it goes; a release that takes one moves it into its own section. 0.7.1 closed two (the playground offers `handoff` and `show_form`; the dashboard formats numbers in English), and 0.7 two more: transcripts kept in the admin store are deleted with their conversation (an app's own `onTranscript` copies stay the app's to delete, and the docs point to `admin.transcripts`), and `sweep()` on the handlers is the sweep helper in core, so a cron route no longer imports `openai`.

**Data that still reaches or stays at OpenAI** ([own your data](docs/own-your-data.md#what-stays-at-openai)):
- **Attachments** without a file store are stored in OpenAI Files until they expire (30 days) or the conversation is deleted, and Files isn't eligible for Zero Data Retention. With your own conversation store and a file store (`createChatHandler({ files })`, such as `s3Files()` from `@boldare/askdare-s3`), they stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI ([ADR-0037](docs/adr/0037-file-store.md), 0.8-f3). What's left: the default `openaiConversations()` still needs OpenAI Files, and such a conversation can't outlive its files: once one expires, the visitor starts a new conversation.
- **Regional endpoints: no live run yet.** `OPENAI_BASE_URL` points every askdare client at a regional endpoint, and [Deployment](docs/deployment.md#regional-openai-endpoints) says what OpenAI's EU endpoint covers (everything askdare calls except the default Conversations API). Probed on 2026-11-26 with a Global project's key: the EU host routes, but answers 401 on responses and conversations without a residency project. The full contract and smoke run still waits for a key from an EU-residency project, which needs OpenAI's sales team ([Live testing](docs/live-testing.md#against-a-regional-endpoint)). A patch, as soon as a key is available.
- **Without OpenAI, one provider for the whole handler:** OpenRouter, from 0.9 ([ADR-0042](docs/adr/0042-provider-profiles.md)). A provider and a key per bot, and Claude directly from Anthropic, come in 0.10.

**Left open by 0.8** (each found by its task; see the ADRs' "As built" sections):
- **Not verified against hosted services:** `@boldare/askdare-s3` 0.1.0 ships without a run against AWS S3 or Cloudflare R2, and the Upstash admin store's prompt versions without a run against a hosted Upstash database (the maintainer's decision, 2026-12-01). CI covers both against MinIO, with path-style URLs, and Redis behind the REST proxy. The live runs in [Live testing](docs/live-testing.md#the-s3-file-store-against-aws-s3-and-r2) and `ASKDARE_TEST_UPSTASH=1`, before the next release that changes either. 0.9 changes the Upstash admin store again (web search counts), so its run is due with 0.9's y1, unless the maintainer skips it and the release notes say so.
- **The site has no eval baseline yet.** Five of its cases failed on retrieval in 0.8's live run, because the docs bot's vector store was last synced on 2026-11-16. `deploy-site.yml` now syncs that store on every deploy, once the `vercel` environment has the secret `OPENAI_API_KEY`. What's left is a 3-run baseline of the site's set (`askdare eval --update-baseline --runs 3`), in parts with `--tag` or with the docs bot's `dailyTokens` raised for the run, since one run of the set spends more than half of it (ADR-0035, "As built in 0.8-q3"). The maintainer, after the release.
- **An empty OpenAI account looks like an outage to `askdare eval`:** the route maps `insufficient_quota` and `credit_balance_exhausted` to `upstream_error`, and the CLI's message names both. A code of its own needs the protocol. Later.
- **Graded eval checks don't gate CI** until a person grades the 60-answer sample s11 prepared (ADR-0035, decision 3). An amendment then lets `correct` fail a run.
- **Finding a conversation's 👎 in its review** reads the bot's ratings of the days it was active, at most 500, so a later rating or one past those pages isn't marked; a query by conversation would be a change to every admin store (ADR-0035, "As built in 0.8-q4"). On request.

**Release and CI:**
- **Auto-merge is off in the repository.** A note for the maintainer, not a task: pull requests are merged by hand until the maintainer changes the setting.

**Stores that survive a deploy:**
- **Pseudonyms don't outlive a `CHAT_SECRET` rotation**, even with `CHAT_SECRET_PREVIOUS`: per-visitor counts in an app's own analytics start over, prompt experiments split again and console sessions end; records stay. Documented in 0.8.x p2 ([Rotating secrets](docs/privacy.md#rotating-secrets)). A key of its own for pseudonyms (`PSEUDONYM_SECRET`) would keep them continuous, at the cost of one more secret and a pseudonym that never changes; with an ADR, if someone needs it.
- Exporting or backing up admin records (the dashboard's history) is left to the store's own backups (Postgres, or Upstash's paid plans). Later, on request.

**Smaller items:**
- A message sent at the moment a compaction is stored gets a "please wait" error (documented in [ADR-0029](docs/adr/0029-compaction-for-item-stores.md)). Later.
- No browser event when a handoff is requested or a form is sent: the headless budget had no room for the 78 bytes. Later, if analytics asks for them.
- The console's playground doesn't show a turn's usage, which reaches `onUsage` only after the stream closes. Later.
- The launcher greeting and the unread badge were checked with VoiceOver on macOS only, not NVDA or VoiceOver on iOS. Before the next greeting change.

## Later

Ordered when a release is planned:
- the console for teams, after 0.8's roles (a record of who opened which transcript, and notes and a status per conversation, are 0.16's): a CSV export of costs and conversations; alerts when a budget runs low or 👎 ratings jump; erasure across all of a signed-in visitor's conversations, which needs an `AdminStore` query by visitor (ADR-0034, when written);
- the AI SDK and AG-UI adapters on the server side, if ADR-0043 leaves them out of 0.9;
- handoff and lead records in the admin store beyond counts, only if ADR-0031's "askdare stores no form values" is revisited for the handoff adapters (ADR-0032);
- adopting an anonymous conversation at sign-in (`reassign`, ADR-0024), and a Postgres turn log (ADR-0027), with rate limits and budgets in Postgres too, so a site that has Postgres and no Upstash can run several instances;
- a deployment guide for a server of your own: Docker, `next start` behind a reverse proxy, one instance or several, and the stores each needs;
- copying and exporting a conversation (business hours are 0.16's);
- a `CustomEvent` for GTM ([ADR-0013](docs/adr/0013-browser-events.md));
- from 0.8's plan, not built in 0.8: `npx @boldare/askdare init` turning the console on with a generated `ADMIN_SECRET` (a form whose submission runs a model turn is 0.14's); admin metrics per conversation: handoff facts per conversation so the resolution rate isn't a daily ratio, a better "unanswered questions" signal than the citation heuristic, more dashboard queries with their Upstash backfill ([ADR-0032](docs/adr/0032-admin-store.md)); the greeting's text following a language switch while it is shown ([ADR-0033](docs/adr/0033-greeting-and-loader-budget.md));
- from the 0.7 decisions, each only when someone asks (ready-made e-mail adapters are 0.16's): handoff reasons a bot defines itself ([ADR-0030](docs/adr/0030-handoff.md)); form fields the model fills in, which first needs an ADR on prompt injection ([ADR-0031](docs/adr/0031-forms-and-leads.md)); a `POST <basePath>/sweep` route for cron services ([ADR-0032](docs/adr/0032-admin-store.md)); a greeting shown once per session even when the visitor ignores it, which would need storage before the visitor acts ([ADR-0033](docs/adr/0033-greeting-and-loader-budget.md));
- WordPress, last: WordPress as a knowledge source through its REST API (pages, posts and custom post types, with what the site removed pruned from the index), and a small WordPress plugin that adds the script tag and, if the site turns it on, hands the cookie banner's consent to the chat.

Considered and not planned (the plan of 2026-12-11 adds the first five):
- voice and omnichannel infrastructure of our own, where hosted products are strongest (we come in through adapters, after 1.0);
- a no-code editor as the core (the studio stays optional, and code stays the source of truth);
- llms.txt as a feature (hardly anyone reads it; at most a source for `kb sync`); an NLWeb `/ask` route is deferred, not refused: [ADR-0048](docs/adr/0048-agents-as-visitors.md)'s decision 10 fixes its shape (retrieval only, behind the agents opt-in) and the signals that bring it in;
- checkout inside the chat (early adoption, wide liability);
- a companion mode and protections for minors (SB 243), unless deployments drift that way;
- price tables in the core (the app passes prices, ADR-0032); loading the greeting as a second script (ADR-0033's fallback, only if the 5.5 KB budget must shrink again); shorter console warnings in the loader (only if the budget gets tight).

## How we track work

- **Tasks live in the repository,** in [`tasks/`](tasks/README.md): one file per task, with its status, lane and dependencies. Only the next release gets task files, with two exceptions: a decision the release after it needs gets its task file one release ahead, and the studio track has its own (`studio-<id>-…`). Anything further out is a section or a line above.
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
- **The size budgets** are reset once per release, by its z1 task, to the size plus 1 KiB ([ADR-0049](docs/adr/0049-size-budgets.md), [`BUDGETS.md`](BUDGETS.md)). Between releases, a task that goes over a budget raises it in its own pull request, with a line in `BUDGETS.md`; only the loader's budget needs an ADR.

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

0.7 and 0.8 were merged through `release/0.7` and `release/0.8`, and both branches are done. 0.8's decisions, spike and docs landed on `main` and its code on `release/0.8`, created from `main` when the first code task started (creating it needs the maintainer's yes), which merged `main` in after each 0.7.x patch; its y1 merged it into `main`.

**Branches.** Patches land on `main` with `--no-ff` and ship as they are ready. 0.9's code targets the integration branch `release/0.9` ([RELEASING.md](RELEASING.md)), created from `main` when its first code task starts, with the maintainer's yes, and merging `main` in after each 0.8.x patch; 0.9's y1 merges it into `main` (see "The 0.9 order").
