# p1. The bot source port in core

- **Status:** blocked
- **Release:** the first core minor after 0.9 (studio track)
- **Lane:** Core
- **Branch:** from the release branch of that minor (for example `feat/bot-source`); the pull request targets it and deletes this file
- **Touches hot files:** Yes: `server/handler.ts`, `next/create-chat-handler.ts`, `server/admin-console.ts`, `server/live.ts`, `server/eval.ts`
- **Changes the public API or the protocol:** Yes: API snapshot, ADR-0006 and a minor changeset. No protocol change.
- **Depends on:** 0.9 on `main` (live chat, the provider profile and the eval fingerprints change the same code)

## Goal

`createChatHandler({ bots: [supportBot, source] })` serves bots an app keeps outside its code, in its own table, a CMS or the studio. An app with bots in code only sees no difference.

## Decisions to read first

[ADR-0040](../docs/adr/0040-studio.md), decisions 2, 4 and 5 and "Settled with the maintainer". s12's [audit](../spikes/s12-studio/AUDIT.md), sections 1, 3 and 6, and its [findings](../spikes/s12-studio/FINDINGS.md). ADR-0004 and ADR-0006.

## What to build

- **Two public types** from `@boldare/askdare/next`: `BotSource` (`name`, `list(signal)`, `get(entry, signal)`) and `BotSourceEntry` (`id`, `revision`, `off`). `bots` takes at most one source, and a source alone is enough.
- **An internal registry** that every bot lookup goes through:
  - code bots first; a source's bot with the same ID is refused and reported through `onError`;
  - the list read at most every 30 seconds, served up to 60 seconds old while a new one is read, waited for past that;
  - each revision read once; concurrent requests share one read;
  - a deadline on each read, and a pause after a failed one;
  - the last good bot kept when a read or a revision fails, else `bot_unavailable`;
  - unknown IDs answered from the list.
- **An off bot answers `bot_unavailable`, except when a visitor deletes their conversation,** which still works. s12's prototype refused both.
- **One check function per bot** with everything startup checks today, in `createChatHandler` and `createRequestHandler`. Code bots pass it at startup, a source's at load. Error messages stay the same.
- **Caches keyed by the bot object, not its ID:** the loader's text and the per-bot files.
- **The loader:**
  - an unavailable source must not leave a default launcher in caches: answer it `no-store`. s12's prototype got this wrong;
  - decide how long a stored bot's loader may be served stale. A code bot's is 5 minutes, then up to a day, which makes an off switch slow.
- **The console, `doctor` and `eval`** read the list from the registry. Live chat asks for the live bots per event.
- **The provider resolver** (ADR-0047, decision 5) is told `revision` beside `botId`, for a bot from the source only, so a draft can run on another provider than the live bot ([ADR-0046](../docs/adr/0046-studio-clients.md), section 2). If 0.10's resolver isn't built yet, the task that builds it adds the field instead.
- **Docs:** a page on keeping bots in your own table, with a source of about 30 lines that checks unknown keys.

The prototype on the local branch `spike/s12-studio-prototype` shows the shape. Don't merge it: it had no review, and it also holds a shared budget and a `liveScope` option that don't belong here.

## Don't touch

- `admin.console.allow` (p2).
- Budgets per client, identity secrets and provider keys (ADR-0046, 0.10).
- Async variants of `getChatConfig` and `getEmbedConfig`: a later task. Until then a source's bot is embedded through the iframe the handler serves, and the docs say so.

## Definition of Done

- [ ] Unit tests: freshness, a failed and a hanging source, a revision that doesn't load, an ID in both places, a bot off (with a visitor deleting their conversation), deleted and unknown, a turn in progress across a new revision, 1,000 unknown IDs making one read, and the resolver getting the revision for a source's bot and none for a code bot
- [ ] A test that the check function refuses what startup refuses, for each check
- [ ] Existing tests pass unchanged
- [ ] The API snapshot, ADR-0006, docs and a minor changeset
- [ ] ADR-0040 gets an "As built" section
- [ ] The maintainer runs `/security-review`
- [ ] `pnpm check` passes
