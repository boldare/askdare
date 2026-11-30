# s12. Audit and spike: bots managed in a database

- **Status:** ready
- **Release:** the studio's own track ([ADR-0040](../docs/adr/0040-studio.md)), before the bot source port in core. It is a task file ahead of its release on purpose: ADR-0040 can't be accepted or broken into tasks without it.
- **Lane:** Spikes
- **Touches hot files:** No. The prototype changes core on a throwaway branch that is never merged.
- **Changes the public API or the protocol:** No
- **Depends on:** none. Reads the 0.8 work in flight (a1 roles, v1 prompt versions, q1 eval, m1, t1 to t4, f1 to f3) as it stands, and says where it conflicts.

## Goal

The evidence ADR-0040 needs before anyone builds the studio:
- an **audit** of what in askdare assumes that bots are code, fixed at startup;
- a **spike** that runs a bot from Postgres through a prototype bot source, end to end.

Each of ADR-0040's open questions then has facts behind it. The maintainer settles them; this task doesn't.

## Why

ADR-0040 is written from the design, not the code. Dynamic bots touch the parts of askdare that are hardest to change later: the public API before 1.0, sealed grants, limits and budgets, the embed path and the threat model. An unknown found after the port ships is a breaking change. Audit first, then prototype only what the audit marks as risky.

## Decisions to read first

- [ADR-0040](../docs/adr/0040-studio.md), including "Open questions". It is Proposed: amend it from what this task finds.
- [ADR-0004](../docs/adr/0004-threat-model.md) and `THREAT_MODEL.md`; [ADR-0006](../docs/adr/0006-support-matrix-and-versioning.md) (public API).
- [ADR-0016](../docs/adr/0016-admin.md), [ADR-0032](../docs/adr/0032-admin-store.md), [ADR-0034](../docs/adr/0034-console-roles.md) (console, sign-in, roles, the function form of `allow`).
- [ADR-0018](../docs/adr/0018-embed-path.md) (`embedPath` and `proxy.ts`), [ADR-0035](../docs/adr/0035-eval.md) (eval), [ADR-0036](../docs/adr/0036-model-settings.md), [ADR-0038](../docs/adr/0038-tools.md) (tools, SSRF limits), [ADR-0039](../docs/adr/0039-prompt-versions.md) (versions).
- `spikes/README.md` for the spike rules.

## Part 1: the audit (before any prototype code)

Output: `spikes/s12-studio/AUDIT.md`. Every claim names a file and function.

1. **Where core assumes a fixed array of bots.** A first pass found these readers of `bots` in `packages/askdare/src`. Confirm each one and find what this list misses (search for lookups by ID, startup checks and anything computed once per handler):
   - `next/create-chat-handler.ts`: duplicate and empty checks, `botOf`, compaction warnings, all at construction;
   - `server/handler.ts`: `new Map(config.bots…)` and every `bots.get(botId)`;
   - `next/get-chat-config.ts` and `next/get-embed-config.ts`: synchronous lookups used by pages;
   - `server/admin-console.ts`: the Bots view, reviews and `doctor`;
   - `cli/doctor.ts`, `cli/init.ts`, `theme/theme.ts`, `embed/loader.ts`, `limits/limits.ts`, `security/human-verifier.ts`, `knowledge/port.ts`, `conversations/*`, `server/stream-turn.ts`, `server/transcript-report.ts`, `openai/conversations.ts`;
   - the app side: `proxy.ts` matching `embedPath`, and `examples/starter/` and `site/` as real users of the API.

   For each one: what it needs from a bot, when (startup, per request, per turn), and what changes if the bot can change or disappear between two requests.
2. **Every `BotDefinition` field, classified.** Database, registry by name, or code only, as ADR-0040's decision 3 proposes. Check each against the code, especially fields that are functions or hold functions (`instructions`, tools, guardrails, handoff availability, forms). Say where the table is wrong.
3. **State keyed by bot.** Sealed grants (`aud` = bot ID), the limits store's keys and daily budgets, the admin store's records and daily rows, resume tokens and the turn log, prompt versions sealed into conversations. What happens to each on a new revision, a renamed bot, a deleted bot and a deleted bot recreated with the same ID.
4. **Threat model.** Write the case "a console account rewrites a bot" in the shape of `THREAT_MODEL.md`: what a stolen owner session or a malicious developer can do with each field from point 2, and which control from ADR-0040 decision 7 stops it. Name anything none of them stops.
5. **Public API impact.** The smallest addition to `@boldare/askdare/next`: the source's type, async config helpers, and what `BotHandle` becomes for a bot that isn't known at build time. Check against ADR-0006 and the API snapshot. Name anything that would be breaking.
6. **The 0.8 work in flight.** For each 0.8 task that changes bots or the console (a1, a2, v1 to v4, q1 to q4, m1, t1 to t4, f1 to f3), say whether it makes the studio easier or harder, and anything worth adjusting in that task now, while it's cheap.
7. **Prior art.** How three or four existing systems handle prompts or bots edited at runtime: caching, revisions and labels, rollback, environments, access control. Candidates: Langfuse or PromptLayer prompt management, Botpress or Voiceflow, Vercel Edge Config or a feature-flag service. Take what applies, with links. No copied text.

The audit ends with a list of what Part 2 must prototype, ranked by risk. Items the audit settles on paper are not prototyped.

## Part 2: the spike

A prototype in `spikes/s12-studio/`, standalone as `spikes/README.md` requires. The core changes it needs live on a throwaway branch, `spike/s12-bot-source`, which is never merged. `FINDINGS.md` links that branch's diff and summarises it.

Prototype at least the following, unless the audit settled it:
1. **A bot source over Postgres:** `list()`, `get(id)` and revisions, with validation through the same schema as `defineBot`. Run Postgres in Docker, as the e2e setup does.
2. **The cache:** a time-to-live plus a revision check. Measure the latency of a turn's bot lookup cold, warm and on a revision change, locally and on one serverless deployment (Vercel preview). Report the numbers, not impressions.
3. **Publishing during a live conversation:** a conversation started on revision A keeps A's version (ADR-0039) after B is published; new conversations get B; a turn in progress finishes on A.
4. **Failure:** the database stops mid-run. With a cached bot, the chat keeps answering; with none, it answers `bot_unavailable`. Nothing falls back to defaults.
5. **Deleted and recreated bots:** grants, budgets and admin records behave as the audit's point 3 says they should.
6. **The page side:** an async `getChatConfig` or `getEmbedConfig`, and `embedPath` matching in `proxy.ts` for a bot that isn't known at build time.
7. **`askdare eval` against a draft revision,** if q1 has landed; otherwise, describe how it would plug in.
8. **Access:** `allow` as a function backed by a users table, with a role change ending the session at the next request (ADR-0034, decision 5), and the last unscoped owner protected.

No studio UI. A seed script or SQL is enough to create and publish revisions.

## What FINDINGS.md must answer

- For each of ADR-0040's eight open questions: the evidence for and against, with no verdict. The maintainer decides.
- Go or no-go for the bot source port, the smallest public API that works, and what in ADR-0040 must change.
- The risks found that ADR-0040 doesn't mention.
- Cost and time spent, and the OpenAI spend (under 10 USD; use a dedicated project with a hard limit).

## Files and area

- `spikes/s12-studio/` (`AUDIT.md`, `FINDINGS.md`, scripts, SQL, small redacted fixtures);
- the throwaway branch `spike/s12-bot-source`;
- `docs/adr/0040-studio.md`, amended from the findings (it stays Proposed).

## Don't touch

- `packages/`, `site/` and `examples/` on `main`. Nothing in `packages/` imports from `spikes/`.
- The 0.8 tasks' branches: the audit reports what to change in them and doesn't change them.
- ADR-0040's open questions: gather evidence, don't settle them.

## Definition of Done

- [ ] `spikes/s12-studio/AUDIT.md`: all seven points, each claim with a file and function, ending in a ranked list for Part 2
- [ ] `spikes/s12-studio/FINDINGS.md`: what was prototyped, the measurements, evidence for each open question, go or no-go, and the API the port would need
- [ ] ADR-0040 amended from the findings, still Proposed
- [ ] No secrets, personal data or production data committed
- [ ] `pnpm check` passes (the spike is outside the workspace)
