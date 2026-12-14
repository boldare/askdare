# s12. The studio: audit, then a spike

- **Status:** ready
- **Release:** studio track (before studio 0.1.0 and the core port)
- **Lane:** Spikes
- **Branch:** from `main` (for example `spike/s12-studio`); the pull request targets `main` with the audit and `spikes/s12-studio/FINDINGS.md` only, and deletes this file. The prototype stays on a branch that is never merged.
- **Touches hot files:** No: the audit is a document, and the prototype lives in `spikes/s12-studio/` (outside the workspace) or on its own branch
- **Changes the public API or the protocol:** No
- **Depends on:** none

## Goal

Evidence for each of [ADR-0040](../docs/adr/0040-studio.md)'s eight open questions and a go or no-go for the bot source port in core. The maintainer can then accept ADR-0040, and the studio's x1 can write the ADR on clients.

## What is decided already

The maintainer's decisions of 2026-11-30 and 2026-12-04 (ROADMAP, "The studio"):
- **An overlay:** an app built only in code installs and pays nothing. A bot moves both ways, imported from code or exported as a `defineBot` snippet.
- **Clients exist only in the studio.** Each maps onto what core already has per bot: bot IDs in the client's space, embed origins, limits and budgets, and console roles scoped to bots.
- **One shared database,** with a `tenant_id` on every row and Postgres Row Level Security.
- **Each client's own keys, providers and models,** handed to core by a resolver registered in code.
- **Users, roles and configuration management in the studio.**

s12 checks that these hold. It doesn't reopen them.

## The audit (first)

Write `spikes/s12-studio/AUDIT.md`, covering:
- everything that assumes bots are fixed code: the handler's startup checks, `server/handler.ts`'s bot map, `getChatConfig` and `getEmbedConfig`, `embedPath` in `proxy.ts`, the console, `doctor`, limits and the loader;
- each `BotDefinition` field (`bot/define-bot.ts`): database, registry by name, or code only;
- state keyed by bot (sealed grants, budgets, admin records, resume, prompt versions) across a new revision, a deleted bot and a recreated one;
- whether "a client is a group of bots" holds in each place above. What a client needs that core lacks per bot: today one provider key per app (0.10 adds a key per bot); a shared budget for a client above its bots' budgets; embed origins per client;
- the threat model (ADR-0004, `THREAT_MODEL.md`) for a console account that rewrites a bot, and for one client's account reaching another client's bots;
- the public API the port needs (ADR-0006);
- conflicts with 0.9 (live chat, themes, the provider profile) and 0.10 (a provider per bot);
- prior art: prompt management tools, bot builders, edge config, and how multi-tenant builders isolate clients.

Rank each risk.

## The spike (then)

Prototype only what the audit ranks as risky, on a branch that is never merged. Measure:
- the cache's latency;
- publishing during a live conversation;
- a database outage;
- access through a function form of `allow`;
- one shared Postgres with Row Level Security serving two clients' bots through the port.

`FINDINGS.md` gives evidence for each open question, a recommendation each, and a go or no-go for the port.

## Don't touch

- Code on `main` or a release branch.
- ADR-0040: it stays Proposed. The maintainer accepts it after this task, and its open questions are answered in the acceptance pull request.

## Definition of Done

- [ ] `AUDIT.md` with every point above, risks ranked
- [ ] `FINDINGS.md` with evidence and a recommendation for each of ADR-0040's open questions, and a go or no-go for the port
- [ ] [`studio-x1`](studio-x1-clients-adr.md) updated with what the findings change
- [ ] `pnpm check` passes
