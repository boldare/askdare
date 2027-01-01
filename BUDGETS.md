# Size budgets

`pnpm check` checks the gzipped size of every bundle askdare ships. The rule is [ADR-0049](docs/adr/0049-size-budgets.md):
- **The loader's budget is hard.** Every page of a site loads it before the visitor does anything, so raising it needs an ADR ([ADR-0033](docs/adr/0033-greeting-and-loader-budget.md)). A feature that is optional for a bot comes as a second script, not in the loader.
- **Every other budget is the size plus 1 KiB of headroom, rounded up to a whole KiB** (2 KiB of headroom over 40 KiB). A pull request that goes over raises the budget itself and adds a line below. A pull request that adds more than 1 KiB to the React entry, the headless case or the embed case needs the maintainer's explicit yes.
- **Each release's z1 task resets** every budget with headroom to that value, up or down, and adds a line here.
- **Bytes are never bought with behavior,** accessibility, security, translations or readable code.

The checks print each bundle's size, budget, room and the value a reset would set. In CI they also write that table to the job's summary.

| Bundle | Check | Kind | Budget (B, gzipped) |
| --- | --- | --- | --: |
| Loader | `packages/askdare/scripts/inline-assets.mjs` | hard | 5,632 |
| Chat app (iframe) | the same | headroom | 58,368 |
| Chat styles, skin styles | the same | headroom | 9,216 each |
| Admin console | the same | headroom | 33,792 |
| Admin console Markdown | the same | headroom | 18,432 |
| Admin console live | the same | headroom | 8,192 |
| Admin console live settings | the same | headroom | 6,144 |
| Admin console chunks on use | the same | headroom | 4,096 each |
| React entry (`@boldare/askdare/react`) | `packages/askdare/scripts/react-size.mjs` | headroom | 46,080 |
| Headless (`Root`, `useChat`) | the same | headroom | 16,384 |
| Embed (`EmbedRoot`, `useChat`) | the same | headroom | 17,408 |
| Admin dashboard script | `packages/askdare-admin/scripts/inline-assets.mjs` | headroom | 11,264 |
| Admin dashboard styles | the same | headroom | 3,072 |
| Fonts of a preset | `packages/askdare/scripts/inline-assets.mjs` | [ADR-0008](docs/adr/0008-ui-customization-and-themes.md) | 83,968 |

## Changes

Newest first. One line per change: the date, the task or pull request, the bundle, its budget before and after, and what the bytes buy.

- **2027-01-01, the reset for 0.10:** no bundle grows here. The chat app 57,344 → 58,368 (55,297 B now), the console's Live view 7,168 → 8,192 (6,309 B), the React entry 44,032 → 46,080 (43,687 B), the headless case 15,360 → 16,384 (14,695 B) and the embed case 16,384 → 17,408 (15,701 B). Every other budget is already at its reset value.
- **2026-12-31, live chat settings in the console (0.10-r3, `feat/live-settings-view`):** the admin console 31,744 → 33,792 (31,932 B now, 31,695 B before), about 240 B. They buy the styles of the Live view's Settings, which count with the page since the console's CSS isn't split: the form's rows, the boxes and the radio group, the message editor's rows on a phone, one width for every date, and the pressed Settings button. The Settings get a chunk of their own, `livesettings`, with a budget of its own, `Admin console live settings`, at 6,144 (4,833 B now): each bot's form with the code's value, the saved one, who changed it and when, Use the code's value, the conflict, the read-only view, the message editor and the page's checks. The Live chunk loads it the first time Settings open, never at sign-in. The Live chunk grows by 141 B for the toggle, inside its 7,168. The budget of the other chunks on use stays at 4,096.
- **2026-12-31, times on the messages visitors see (0.10-r5, `feat/message-times-chat`):** the chat app 54,272 → 57,344 (54,833 B now, 53,064 B before), about 1.8 KB. The React entry grows by 1,395 B, from 41,823 to 43,218 B, inside its budget of 44,032. That is more than 1 KiB, and the maintainer said yes to it on 2026-12-31, as ADR-0049 decision 3 asks. The bytes buy ADR-0058 in the chat: r4's shared module for times (the groups and day separators, "Today", "Yesterday" and the dates from `Intl`, the short and full times), about 1 KB of it, and `MessageTime`, `Day` and the placement over the messages shown, which keeps a streaming answer from rendering earlier messages again. The chat app also holds the gallery's fixed times and its `times` state. The headless case grows by 21 B and the embed case by 26 B, for the page's clock on new messages. The chat and skin styles grow by about 210 B each, still inside 9,216.
- **2026-12-30, the Live view in the console (0.10-j4, `feat/console-live-view`):** the admin console 29,696 → 31,744 (30,148 B now), about 2 KB. They buy the poll of live chats and the count of waiting ones on the Live tab and in the title, which the page's own script holds, and the Live view's styles, which count with the page since the console's CSS isn't split. The Live view's chunk gets a budget of its own, `Admin console live`, at 7,168 (5,445 B now): the view, taking chats, renewal and alerts, loaded at sign-in only for a user who may answer live chats. The budget of the other chunks on use stays at 4,096.

- **2026-12-28, marked 18.4.4 (`build/dependencies-0.10`):** about 2.4 KB in every bundle that renders Markdown, all of it marked's own growth since 18.4.2. The React entry 39,936 → 44,032 (40,969 B now), the chat app 52,224 → 54,272 (51,795 B) and the console's Markdown 16,384 → 18,432 (17,309 B). They buy fixes for text that took quadratic time to parse and froze the page (a list item of 80,000 characters: 1,069 ms before, 12 ms now), and for tables, emphasis, autolinks and code in lists that parsed wrong.
- **2026-12-24, 0.9's API review (z1):** the reset for the release. The chat app 51,200 → 52,224 (49,305 B now) and the React entry 38,912 → 39,936 (38,443 B), for live chat, looks switched at runtime and the AI mark. Every other budget is already at its reset value. The one dependency in the React entry is marked, about 12.8 KB of it, and its unused options are already built out, so no saving above 1 KiB was found.
- **2026-12-24, live chat hardening (`fix/live-chat-hardening`):** the headless case 13,312 → 15,360 (13,556 B now) and the embed case 14,336 → 16,384 (14,530 B). About 610 B in each: a message goes only to the person and the conversation it was written in, live messages keep their order and outlive the page, and a text that wasn't delivered comes back.
- **2026-12-22, merging `main` into `release/0.9`:** marked 18.4.2 adds about 0.9 KB to every bundle that renders Markdown. The React entry 36,864 → 38,912 (37,481 B now), the chat app 48,128 → 51,200 (48,310 B) and the console's Markdown 15,360 → 16,384 (14,913 B).
- **2026-12-20, ADR-0049:** the first reset, measured on `release/0.9` at f523b6be.
  - Raised: the React entry 35,840 → 36,864, the headless case 12,288 → 13,312 and the chat and skin styles 8,192 → 9,216.
  - Lowered: the chat app 51,200 → 48,128, the admin console 30,720 → 29,696, its chunks on use 6,144 → 4,096, the dashboard script 12,288 → 11,264 and its styles 4,096 → 3,072.
  - Unchanged: the embed case, the console's Markdown and the loader.
