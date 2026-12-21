# ADR-0028: A 34 KB budget for the React entry, for Markdown fixes

- **Status:** Accepted (decision 3, room first, superseded by [ADR-0049](0049-size-budgets.md))
- **Date:** 2026-11-23
- **Supersedes in part:** [ADR-0023](0023-human-check-and-react-budget.md), decision 5 (the 33 KB budget of `@boldare/askdare/react`). The rest of ADR-0023 stands.

## Context

`@boldare/askdare/react` bundles `marked` to render answers. On `main` the entry is 33,374 of its 33,792 bytes gzipped (ADR-0023).

`marked` 18.2.1, a patch release, fixes about fifteen CommonMark cases our answers can hit: block quotes and lists with lazy lines, tabs, link destinations, bracket escapes in code spans, task-list markers and trailing blank lines in fenced code. Its own bundle grows by about 450 bytes gzipped, which takes the entry to about 33,980 bytes, over the budget.

ADR-0017 says a further addition needs room made first. A bug-fix release of the Markdown renderer isn't an addition we chose, and keeping `marked` pinned would mean skipping its fixes, and any later security fix built on them, until room is made.

## Decision

1. `@boldare/askdare/react` may take up to **34 KB** gzipped in an app's bundle (`packages/askdare/scripts/react-size.mjs`). The headless budget (12 KB for `Root` and `useChat`) and the embed budget (14 KB) are unchanged.
2. We take `marked` 18.2.1 now.
3. ADR-0017's rule applies again from 34 KB: the next feature that grows the entry makes room first.

## Consequences

- Answers render the CommonMark cases above correctly.
- About 800 bytes of headroom remain for future `marked` patches; features still have to make room.
- Making room in the entry (for example lazy-loading the Markdown renderer or the default look) stays a candidate task, not part of this decision.

## Alternatives considered

- **Pin `marked` at 18.2.0 and ignore it in Dependabot:** keeps the budget, but leaves rendering bugs in and puts every later `marked` release behind a refactor.
- **Make room first:** the right long-term move, but a refactor of the entry shouldn't block a patch-level dependency update.

## As measured

- **2026-12-14, 0.9-b1** (`scripts/react-size.mjs`, Node 24): `react.js` from 35,288 to 34,649 of 35,840 B gzipped (35 KiB in the script since the `marked` 18.4.1 update), the headless case from 12,014 to 11,781 of 12,288, the embed case from 12,777 to 12,589 of 14,336.
- **2026-12-20, 0.9-h2** (`scripts/react-size.mjs`, Node 24), live chat in the chat (ADR-0044), with the budgets of ADR-0049: `react.js` from 34,885 to 35,926 of 36,864 B gzipped, the headless case from 11,892 to 12,688 of 13,312, the embed case from 12,848 to 13,667 of 14,336. More than ADR-0044's estimate (+420 and +350 B): the abort of `/live` reads, every reply announced, the read on load of a long chat, a message sent after the chat ended going to the bot (or, when it couldn't go out, back to the message field) and the validator's check that a person's message carries text only cost the rest. The loader grew 3 B (`from` in its event allowlist), to 5,512 of 5,632.
