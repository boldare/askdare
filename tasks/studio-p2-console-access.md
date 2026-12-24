# p2. Console access from a function

- **Status:** blocked
- **Release:** the same core minor as p1 (studio track)
- **Lane:** Core
- **Branch:** from the release branch of that minor (for example `feat/console-allow-function`); the pull request targets it and deletes this file
- **Touches hot files:** Yes: `server/admin-console.ts`, `next/create-chat-handler.ts`
- **Changes the public API or the protocol:** Yes: API snapshot, ADR-0006 and a minor changeset. No protocol change.
- **Depends on:** studio-p1 (the console reads its bots from the registry)

## Goal

`admin.console.allow` also takes a function, so an app can keep console users in its own database and a change applies at the user's next request. The map and the list in code work as today.

## Decisions to read first

[ADR-0040](../docs/adr/0040-studio.md), decision 6. ADR-0034, decisions 3 to 5. ADR-0004 and T35 in `THREAT_MODEL.md`. s12's [findings](../spikes/s12-studio/FINDINGS.md), "Access through a function".

## What to build

- **`allow: async (sub) => role | { role, bots } | undefined`,** asked with the verified `sub` at sign-in and on every console request. No cache in core; the app may keep its own.
- **The answer is checked like a map's entry.** An unknown role or key lets nobody in and is reported. One difference: `bots: []` is allowed and means no bots, since a new team has none yet.
- **It fails closed:** an error or a missed deadline answers `bot_unavailable` and is reported. `ADMIN_SECRET` never asks the function.
- **The session holds no bots for these users.** They are read from the function's answer on every request, so a new bot signs nobody out and the token stays small. A changed role still ends the session.
- **Absent bots in a session must never read as "every bot"** for these users. Mark the session, and test it.

## Don't touch

- Roles: ADR-0034's four stay.
- Who signs identity tokens (ADR-0046).

## Definition of Done

- [ ] Unit tests: a role changed, a user removed, bots added and removed, `bots: []`, a function that throws or hangs, an invalid answer, and `ADMIN_SECRET` during a failure
- [ ] A test that every console action uses the scope of the current answer, not the session's
- [ ] Existing tests pass unchanged
- [ ] The API snapshot, ADR-0006, ADR-0034 (an amendment), T35, docs and a minor changeset
- [ ] The maintainer runs `/security-review`
- [ ] `pnpm check` passes
