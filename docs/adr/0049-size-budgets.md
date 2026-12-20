# ADR-0049: Size budgets with headroom, and a hard budget for the loader

- **Status:** Accepted on 2026-12-20 by the maintainer
- **Date:** 2026-12-20
- **Supersedes in part:** [ADR-0028](0028-react-budget-34-kb.md), decision 3 (a feature that grows the React entry makes room first), and the rule of [ADR-0017](0017-tool-renderers.md) and [ADR-0023](0023-human-check-and-react-budget.md) that it restated.
- **Amends:** [ADR-0044](0044-live-chat.md), decision 7 (a budget raise only by its own ADR).
- **Related:** [ADR-0033](0033-greeting-and-loader-budget.md) (the loader's budget), [ADR-0048](0048-agents-as-visitors.md) (WebMCP in the loader).

## Context

`pnpm check` fails when a bundle goes over its gzipped size budget. The budgets are worth keeping: they make the cost of every change visible and stop growth nobody decided on.

The rule around them isn't worth keeping. Each budget sits just above the size of its day, and the next feature makes room first (ADR-0017, ADR-0028, ADR-0044). In practice:
- **Features wait on room.** Room-making tasks came before features in 0.7, 0.8 and 0.9, and ADR-0023, ADR-0028 and ADR-0033 raised budgets anyway.
- **The rule is already bent.** Two raises went in without an ADR: the React entry to 35 KiB (097e105f) and the console's Markdown chunk to 15 KiB (94e84da3).
- **Savings now cost behavior.** 0.9-h2 ended 112 B over the headless budget, after 0.9-b1 had made room for it. It had already dropped the abort of its `/live` reads, and only behavior was left to cut.

A byte doesn't cost the same everywhere:
- **The loader** runs on every page of a site, before anyone acts.
- **Everything else** loads when the chat opens, or ships in an app that decides when to load it. There, 112 B is about 2 ms on a slow 3G connection.

## Decision

1. **The loader's budget stays hard.** It stays 5,632 B, raised only by an ADR with same-behavior savings measured first (ADR-0033). An optional feature that would add more than about 100 B to the loader ships as a second script, which only bots that use it load.
2. **Every other budget is the size plus headroom.** That is the measured size plus 1 KiB (2 KiB for a bundle over 40 KiB), rounded up to a whole KiB.
3. **A pull request that goes over a budget raises it,** to that value, with a line in `BUDGETS.md`: what grew, by how much and for what.
   - No ADR is needed.
   - Adding more than 1 KiB to the React entry, the headless case or the embed case needs the maintainer's explicit yes.
4. **Each release resets the budgets,** up or down, in its z1 task. The same task looks for savings worth more than 1 KiB. Making room never blocks a feature.
5. **Pay for what you use.** An optional feature that adds more than 512 B to the headless case is built so that apps without it don't ship it. If it can't be, its ADR says why. Live chat and forms stay as they are; before 1.0, a task checks which existing features could move out.
6. **Bytes are never bought with behavior,** accessibility, security, translations or readable code.
7. **CI's numbers decide.** Each check prints the size, the budget, the room left and the reset value. CI also writes them to the job's summary.

This change makes the first reset:
- the React entry goes from 35 to 36 KiB, the headless case from 12 to 13 KiB, and the chat's styles from 8 to 9 KiB;
- the chat app, the admin console and the dashboard come down;
- the loader and the embed case don't change.

[`BUDGETS.md`](../../BUDGETS.md) lists every budget and its history.

## Consequences

- **h2 fits** (headless 12,400 of 13,312 B) and puts back the abort of its `/live` reads. **t1 fits too.**
- **Features stop waiting on room-making tasks,** and ADRs stop negotiating bytes.
- **The price:** a bundle can grow by about 1 KiB per release with only a line in `BUDGETS.md`. The trend stays visible there, bigger steps need the maintainer, and decision 5 keeps optional features out of the shared code.
- **Budgets with slack come down,** so growth there shows again.

## Alternatives considered

- **Keep "make room first":** a task per feature for savings that shrink each time, harder code, and now lost behavior.
- **Raise the headless budget once for h2:** t1 and the next feature hit the same wall.
- **Report sizes without budgets:** growth happens without anyone deciding on it.
- **Headroom of 10%:** about 3.5 KiB in the React entry, enough to hide a whole feature.
- **A bot that comments sizes on each pull request:** it needs write access or a third-party app, and the job's summary shows the same table.
