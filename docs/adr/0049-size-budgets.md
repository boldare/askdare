# ADR-0049: Size budgets: a hard limit on the host page, headroom everywhere else

- **Status:** Proposed
- **Date:** 2026-12-20
- **Supersedes in part:** [ADR-0028](0028-react-budget-34-kb.md), decision 3 (the next feature that grows the React entry makes room first), and with it the rule of [ADR-0017](0017-tool-renderers.md) and [ADR-0023](0023-human-check-and-react-budget.md) it restated. The rest of ADR-0028 stands.
- **Amends:** [ADR-0044](0044-live-chat.md), decision 7 (a budget raise only by its own ADR). [ADR-0041](0041-runtime-themes.md)'s and ADR-0044's "the next feature makes room first" no longer apply.
- **Keeps:** [ADR-0033](0033-greeting-and-loader-budget.md), decision 2 (the loader's 5,632 B, raised only by an ADR), and [ADR-0008](0008-ui-customization-and-themes.md)'s font budget.
- **Related:** [ADR-0005](0005-embedding-model.md) (the loader), [ADR-0011](0011-react-api-and-inline-chat.md) (the React entry), [ADR-0018](0018-embed-path.md) (the embed case), [ADR-0032](0032-admin-store.md) (the console), [ADR-0048](0048-agents-as-visitors.md) (WebMCP in the loader).

## Context

askdare checks the size of every bundle it ships, gzipped, in `pnpm check`: the loader and the chat app in `packages/askdare/scripts/inline-assets.mjs`, the React entry, the headless case and the embed case in `packages/askdare/scripts/react-size.mjs`, and the admin dashboard in `packages/askdare-admin/scripts/inline-assets.mjs`. The checks are worth keeping. They make the cost of each change visible, they stop the slow growth nobody decided on, and a small widget is part of what askdare offers against hosted chat widgets.

The rule around them has a cost, though. Each budget was set a little above the size of its day. ADR-0017 then said the next addition makes room first, and ADR-0028 and ADR-0044 repeated it. Since then:
- **Every feature that touches the chat negotiates bytes.** There were room-making tasks in 0.7 (b1, which found the entry already had room), 0.8 (b1, #244) and 0.9 (b1, #349). ADR-0023, ADR-0028 and ADR-0033 each raised a budget, and ADR-0041 and ADR-0044 spend sections on bytes.
- **The rule is already bent.** The React entry went to 35 KiB for `marked` 18.4 (097e105f) and the console's Markdown chunk to 15 KiB (94e84da3) in commits, with no ADR. The rule says one thing and practice does another.
- **It now costs quality.** 0.9-h2 (live chat in the chat) stopped 112 B over the headless budget, after 0.9-b1 had made room for it. To get closer, it had already given up aborting its `/live` reads on `stop()`; it drops their late answers instead. The cuts left to it remove behavior: the fallback from a `409` to `/live`, the "chat ended" text in the visitor's language, and the guard that keeps files out of a message to a person.
- **Each round finds less.** Same-behavior savings come from the same code each time, and they make it harder to read: shorter names, merged branches, helpers inlined.

What a byte costs also depends on where it loads:

| Bundle | Loads | Size on `release/0.9` (B, gzipped) | Budget | Room |
| --- | --- | --: | --: | --: |
| Loader | on every page of the site, before the visitor does anything | 5,509 | 5,632 | 123 |
| Chat app (iframe) | when the visitor opens the chat | 45,394 | 51,200 | 5,806 |
| Chat styles, skin styles | with the chat | 7,296, 7,202 | 8,192 | 896 |
| React entry | in the app's bundle, where the app puts the chat | 34,885 | 35,840 | 955 |
| Headless (`Root`, `useChat`) | the same | 11,892 | 12,288 | 396 |
| Embed (`EmbedRoot`, `useChat`) | at the bot's `embedPath`, when the chat opens | 12,848 | 14,336 | 1,488 |
| Admin console, its chunks | for the team, in the console | 28,164; 14,021; 2,768 | 30,720; 15,360; 6,144 | |
| Admin dashboard script, styles | for the team | 9,394; 1,281 | 12,288; 4,096 | |

Measured on `release/0.9` at f523b6be with Node 24's zlib on macOS. CI's zlib on Linux gives about 30 B more per bundle (ADR-0044).

Only the loader is paid by every visitor of every page, whether or not they chat, and it counts toward the host page's own performance. The rest loads when someone opens the chat, or ships in an app that decides itself when to load it. On a slow 3G connection, 112 B is about 2 ms.

## Decision

### 1. Two kinds of budget

- **Hard:** code every host page loads before the visitor acts. Today that is only the loader.
- **With headroom:** everything else. That covers the chat app and its styles, the React entry, the headless case, the embed case, the admin console and its chunks, and the admin dashboard.

The fonts keep ADR-0008's budget. It limits what a preset downloads, not code.

### 2. The hard budget stays as it is

- The loader keeps 5,632 B. Raising it needs an ADR, with the same-behavior savings tried first and measured (ADR-0033, decision 2).
- **A feature that is optional for a bot and would add more than about 100 B to the loader** comes as code that only the bots using it fetch: a second script, as ADR-0033 measured. Everyone's loader doesn't grow for it. This applies to WebMCP from the loader (ADR-0048) and anything like it.

### 3. A budget with headroom is the size plus 1 KiB, rounded up

- A budget with headroom is the measured size plus its headroom, rounded up to a whole KiB.
- The headroom is 1 KiB, or 2 KiB for a bundle over 40 KiB (today the chat app).
- `scripts/size-budgets.mjs` holds this rule as `resetBudget`.

### 4. Going over raises the budget in the same pull request

- A pull request that takes a bundle over its budget raises the budget itself, to the value of decision 3. It adds a line to `BUDGETS.md` with the date, the task or pull request, the bundle, the bytes added and what they buy.
- That needs no ADR and no room-making task first. The raise is in the diff, and the review asks whether the cost is fair for what the feature gives.
- **A pull request that adds more than 1 KiB** to the React entry, the headless case or the embed case needs the maintainer's explicit yes in the pull request. The feature's ADR or the pull request also says why the bytes can't be paid only by the apps that use the feature (decision 6).

### 5. Each release resets the budgets, in both directions

- The release's z1 task sets every budget with headroom to the value of decision 3. Budgets that grew go up and budgets with more room than that come down. One line in `BUDGETS.md` records it.
- This keeps every budget about 1 KiB above the real size. Growth stays visible without blocking each feature in turn.
- In the same pass, z1 looks for structural savings: dead code, a dependency that grew, a part that could load on use. A saving worth more than 1 KiB gets a task. Making room is never a blocker in front of a feature.

### 6. Pay for what you use

- A feature that only some bots turn on, and that adds more than 512 B to the headless case, is built so apps that don't use it don't ship it. That can mean its own primitive or import that tree-shaking drops, or a chunk loaded on use. The feature's ADR decides how. When a split can't be done, the ADR says why.
- This isn't retroactive: live chat (ADR-0044) and forms (ADR-0031) stay in the shared code. Before 1.0, a task measures which optional features could move out of it.

### 7. Bytes are never bought with behavior

- Correctness, accessibility, security, translations and readable code come before bytes.
- Review rejects byte-golfing: shortened names in source, a dropped `AbortController`, a check removed to save a few bytes, merged branches that hide intent. Minifying is the minifier's job.

### 8. How sizes are measured and shown

- CI's numbers (Linux, Node 24, its zlib) decide.
- Every check prints each bundle's size, budget, room and reset value. In CI it also writes them to the job's summary as a table, so a pull request's sizes can be read without a local build.

### 9. The first reset, in this change

| Bundle | Budget before | Budget now |
| --- | --: | --: |
| Loader (hard) | 5,632 | 5,632 |
| Chat app | 51,200 (50 KiB) | 48,128 (47 KiB) |
| Chat styles, skin styles | 8,192 (8 KiB) | 9,216 (9 KiB) |
| React entry | 35,840 (35 KiB) | 36,864 (36 KiB) |
| Headless | 12,288 (12 KiB) | 13,312 (13 KiB) |
| Embed | 14,336 (14 KiB) | 14,336 (14 KiB) |
| Admin console | 30,720 (30 KiB) | 29,696 (29 KiB) |
| Admin console Markdown | 15,360 (15 KiB) | 15,360 (15 KiB) |
| Admin console chunks on use | 6,144 (6 KiB) | 4,096 (4 KiB) |
| Admin dashboard script | 12,288 (12 KiB) | 11,264 (11 KiB) |
| Admin dashboard styles | 4,096 (4 KiB) | 3,072 (3 KiB) |

## Consequences

- **h2 fits as built.** Its headless case is 12,400 of 13,312 B and its React entry 35,511 of 36,864 B. It puts back the abort of its `/live` reads, and it needs no room-making task.
- **t1 fits too.** It adds about 40 B to the entry and 19 B to the headless case (ADR-0045).
- **Features stop waiting on bytes.** Task plans lose their "make room first" steps, and ADRs no longer budget bytes between features.
- **The bundles can grow by up to about 1 KiB per release without anyone saying more than a line.** Bigger steps need the maintainer's yes. `BUDGETS.md` shows the trend, and decision 6 pushes optional features out of the shared code.
- **The loader stays as strict as before.** It is the only bundle every visitor pays for.
- **Budgets with more room than they need come down** at this reset, for the chat app, the console and the dashboard. Growth there is visible again.

## Alternatives considered

- **Keep "make room first":** the history above shows its cost. It spends a task per feature on diminishing savings, makes code harder to read, and now trades behavior for bytes. It is also already bypassed in practice.
- **Raise the headless budget once for h2, keep the rule:** t1 and the next feature hit the same wall, and the rule stays out of step with practice.
- **No budgets, only a size report:** growth nobody decided on goes unnoticed. The budget is what makes a raise a decision.
- **Headroom as a percentage (10%):** about 4.5 KiB for the chat app and 3.5 KiB for the React entry. That is loose enough to hide a whole feature.
- **A size bot commenting on each pull request:** it needs a token with write access, or a third-party app. The job summary shows the same table with no new permissions.
- **Load live chat's code on use now:** ADR-0044 rejected a lazy chunk. Decision 6 applies to features decided from now on, and the review before 1.0 can reopen it.
