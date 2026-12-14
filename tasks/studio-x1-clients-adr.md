# x1. Decision: clients in the studio (ADR-0046)

- **Status:** blocked
- **Release:** studio track (before studio 0.2)
- **Lane:** Decisions
- **Branch:** from `main` (for example `docs/adr-0046-studio-clients`); the pull request targets `main` and deletes this file
- **Touches hot files:** No: an ADR
- **Changes the public API or the protocol:** No (the ADR plans the studio's and the port's API)
- **Depends on:** studio-s12 (its findings), and ADR-0040 accepted. ADR number **0046** is reserved for this task.

## Goal

An accepted ADR, extending ADR-0040, that lets one installation serve many clients: an agency or a SaaS company with each client's own people, bots, budgets, keys and bill. Core never learns about clients, and an app built only in code is unaffected.

## Decisions it writes down (the maintainer, 2026-12-04)

- **Clients exist only in the studio** and map onto what core has per bot:
  - bot IDs in the client's space (`acme/support`), so conversations, grants, budgets, limits, admin records and prompt versions separate by themselves;
  - embed origins (`security.allowedOrigins`);
  - limits and daily token budgets;
  - console roles scoped to bots (ADR-0034), which the studio derives from the client's space.
- **One shared database,** with a `tenant_id` on every row and Postgres Row Level Security.
- **Each client's own keys, providers and models.** Keys are stored with envelope encryption (the master key in the environment) and handed to core by a resolver registered in code. Code registers the allowed providers (0.10's profiles), and the studio picks the provider, model and key per client or bot.
- **Users, roles and configuration management in the studio:** drafts, publish, rollback, invitations and the audit log, with roles limited to a client's space (ADR-0040, decisions 5 and 6).

## Questions the ADR answers

1. **The data model:** clients, spaces, memberships, bots, revisions and keys. Where `tenant_id` lives, and how Row Level Security is set per request (a session variable, a role per client) without leaking across a pooled connection.
2. **Keys:** the envelope scheme, rotating the master key, who can see or replace a client's key, what the audit log records, and what `doctor` checks.
3. **Embed origins per client from the database,** within the origins code allows. This is a new case in `THREAT_MODEL.md`: a client's admin adding an origin they don't own.
4. **A shared budget per client** above its bots' budgets: whether core needs it (a budget key the resolver supplies) or the studio enforces it. Weigh this against s12's findings.
5. **Roles:** ADR-0034's four, scoped to a space, plus the agency's own roles across spaces. Whether a fifth role, `editor`, is needed (ADR-0040's open question 3).
6. **Cost and usage per client,** with an export for re-invoicing (studio 0.2), from the admin records' per-bot data.
7. **Templates:** a new client's bots created from a template, and what a template may hold.
8. **White-label (studio 0.3):** the console's logo, colors and domain per agency; embed domains per client. List the constraints now so 0.1's data model allows them.
9. **Public surface:** the studio package's exports, and any change to the core port (ADR-0006).

## How

- Read ADR-0040, ADR-0034, ADR-0004, ADR-0039, ADR-0042 and 0.10's x1 (ADR-0047) if it is written, and s12's `AUDIT.md` and `FINDINGS.md`.
- Use the `adr` skill. Proposed until the maintainer accepts it.

## Don't touch

- Code. ADR-0040: it gets one "Extended by" line.

## Definition of Done

- [ ] ADR-0046 answers every question above, with the maintainer's decision
- [ ] `docs/adr/README.md` lists it; ADR-0040 has the "Extended by" line; `THREAT_MODEL.md` gains the new cases
- [ ] `pnpm check` passes
