# ADR-0051: Moving conversations from OpenAI into your own store

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see [Settled with the maintainer](#settled-with-the-maintainer-2026-12-25)). Decision 11 was corrected after a live check on the same day, and the maintainer accepted the correction. For 0.10. Built by task 0.10-m1.
- **Date:** 2026-12-25
- **Extends:** [ADR-0024](0024-conversation-store.md) (the `ConversationStore` port gains an optional method).
- **Related:** [ADR-0003](0003-conversation-state.md) (OpenAI Conversations as the default), [ADR-0004](0004-threat-model.md) (tokens, no content in logs), [ADR-0009](0009-visitor-identity.md) (owners), [ADR-0022](0022-guardrails-implementation.md) (fixed notes), [ADR-0029](0029-compaction-for-item-stores.md) (compaction), [ADR-0032](0032-admin-store.md) (the admin store's list of conversations), [ADR-0037](0037-file-store.md) (files), [ADR-0039](0039-prompt-versions.md) (prompt versions), [ADR-0042](0042-provider-profiles.md) and [ADR-0047](0047-native-adapters-and-state.md) (other providers need an item store).
- **Evidence:** askdare's code on `release/0.10` at `f4dbdb9a`, spike S7 ([findings](../../spikes/s7-store/FINDINGS.md)) and OpenAI's public docs, read on 2026-12-25 (see [Sources](#sources)). No request was sent to any API for this ADR. What deleting does was checked live on the same day in separate work, with test text only; its write-up is due with the docs corrections in [boldare/askdare#418](https://github.com/boldare/askdare/pull/418).

## Context

A bot that starts on OpenAI's default keeps its conversations in OpenAI's Conversations API. Moving it to Postgres today starts every visitor afresh: [Own your data](../own-your-data.md) says "existing conversations are not copied" and advises moving before launch. 0.10 makes the move more common, because a bot on any other provider, or with a key of its own, needs an item store (ADR-0047). The roadmap therefore plans `askdare migrate`.

### What OpenAI's API offers

| Topic | Fact on 2026-12-25 | What it means here |
| --- | --- | --- |
| Finding conversations | The reference has create, retrieve, update and delete for a conversation, and create, list, retrieve and delete for its items. **Nothing lists conversations** | The IDs must come from somewhere else (decision 1) |
| Reading one | `created_at` and `metadata`; items in pages of up to 100. Items carry **no time and no model** | Times and reasoning can't be copied faithfully (decisions 7 and 8) |
| Deleting one | "Items in the conversation will not be deleted." **The live check agrees:** the conversation and its items answer 404, but an `item_reference` with an old message's ID, added to another conversation of the same project, brings its full text back. Deleting each item first changes nothing, and of 20 items deleted in parallel, 17 were still listed | Deleting the source hides it and doesn't erase it (decision 11) |
| Retention | Conversations and items are kept until deleted, not for 30 days. `/v1/conversations` isn't eligible for Zero Data Retention (ZDR) | Nothing disappears by itself after a move |
| Rate limits | The guide doesn't mention the Conversations endpoints | Slow by default (decision 10) |
| Region | The data residency page doesn't list `/v1/conversations` | A move to the EU includes this one |

### What askdare's code gives us

- **A visitor's handle carries the conversation's ID.** The resume token seals it with the bot, the owner and the prompt version, and lives 30 days from the latest answer. Feedback handles add the ID of an answer (`msg_…`). Both accept any ID of letters, digits, `_` and `-`, so `conv_…` is valid whichever store is behind it.
- **The server compares owners by itself.** It asks the store for `info()` and compares its bot and owner with the token's.
- **`postgresConversations()` accepts only UUIDs** and picks them itself. `create()` takes neither an ID nor a time.
- **Notes are messages.** Guardrail, handoff, form and live chat notes are `developer` messages with a fixed first line. History, live chat and the console read them.
- **An item store never holds a call without its output.** OpenAI's store can: a turn that died, or an approval card nobody answered. Replaying such a call to the Responses API answers 400 (S7, probe p1).
- **The admin store lists conversations,** with their last activity, for as long as it keeps records (30 days by default). It is the only list askdare has.

## Decision

### 1. Two ways to find conversations, and no promise to find all

**Recommended: both, over one shared import.**

| | Import on return | Bulk copy |
| --- | --- | --- |
| Where | A wrapper around the store, in the app | `askdare migrate conversations`, in the CLI |
| IDs come from | The visitor's own handle | The admin store, or a file the operator has |
| Covers | Every conversation a visitor can still open | Every conversation somebody has the ID of |
| Target | Any store with `import` (decision 3) | Postgres |

```ts
conversations: importOnReturn({
  from: openaiConversations(),
  to: postgresConversations(),
}),
```

```bash
npx askdare migrate conversations --from-admin-store --dry-run
npx askdare migrate conversations --ids conversations.txt
```

- **Import on return is the main way.** Nobody has to collect IDs. A handle lives 30 days from the latest answer, so 30 days after the switch no visitor can open a conversation that wasn't imported, and the wrapper can go.
- **The bulk copy is for the rest:** conversations wanted for review, or a site that wants to leave OpenAI on a date. `--from-admin-store` reads the admin store in the same Postgres. `--ids` reads one ID per line from a file, or from standard input with `-`: an app with another admin store can page through its `conversations()`, and one that saves transcripts has the ID in `onTranscript`.
- **Conversations nobody has the ID of stay at OpenAI.** The docs must say so, and must not send people to the dashboard as if it were a complete list.
- **Both are opt-in.** Without them, everything works as today.
- **The name has two words,** because `askdare-postgres migrate` already creates the schema. `askdare migrate` alone prints its usage and names that command.

### 2. Handles stay valid: the conversation keeps its ID

**Recommended:** an imported conversation keeps its `conv_…` ID, and its items keep theirs.

- Resume tokens, feedback handles and admin records then point at the right conversation, with **no change to `server/handler.ts`, the tokens or the protocol**.
- The prompt version is sealed in the token (ADR-0039), so it survives too.
- One thing breaks once: a "load earlier messages" cursor issued before the move is OpenAI's. It fails, and the chat needs a reload.

### 3. The port gets one optional method

```ts
interface ConversationStore {
  /**
   * Stores a whole conversation under a given ID, all or nothing. Resolves to `false`, and
   * changes nothing, when the ID is already there. Absent on stores that can't take one.
   */
  import?(conversation: ImportedConversation, signal?: AbortSignal): Promise<boolean>;
}

interface ImportedConversation extends ConversationOwner {
  readonly id: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly items: readonly StoredItem[];
}
```

- **Optional,** so custom stores keep compiling. `importOnReturn` refuses a `to` without it when the app starts. The contract suite tests the method when it is present.
- **Postgres:** the row's UUID is derived from the ID with SHA-256, so lookups stay on the primary key. A nullable column holds the original ID, which `info` and `sweep` return. That is migration 3 of the `conversations` part; adding a nullable column rewrites no rows.
- **Item times** are 0, which the port already defines as "the store doesn't know".

### 4. Ownership is copied, never decided

- The bot and owner are copied exactly. A conversation from 0.5 or earlier, which has only `askdare_visitor`, becomes `visitor:<id>`, as the server reads it today.
- **A conversation without `askdare_bot` is skipped.** The project may hold other apps' conversations.
- **The wrapper's `info()` reads the source's metadata and copies nothing.** The first `context`, `page` or `append` imports. So deleting an old conversation doesn't copy it first.
- **The server's owner check stays the only gate.** Some routes call `info()` and read the items at the same time, so a copy can start before the check ends. That gives nobody access: the ID comes from a sealed handle, the copy keeps the source's owner, and a mismatch is refused as today.
- A signed-in user's owner is an HMAC keyed by `CHAT_SECRET`, and the copy keeps it. Changing the secret affects a copy exactly as it affects a conversation today, so operators shouldn't do both at once.
- Nothing merges a visitor's conversations with a user's.

### 5. askdare's notes and markers are copied as they are

- Developer notes and form values are copied byte for byte and in order. A handoff or live chat therefore keeps its state, and the console shows the same marks.
- **Citations are resolved during the import,** because an item store keeps them with the text (ADR-0024 decision 8). For `file_search` they come from the stored results. For a bot with its own index, the titles come from the stored search output. The links aren't in it: they need the index, which is an optional `index` setting of the wrapper and `--index` in the CLI. Without it, old sources show a title and no link.
- The import reads **every** page first and maps once, since an answer's sources can be on the page before it.

### 6. Files are not copied

- A message keeps its reference to the OpenAI file. In the same project the model can read the file until it expires, 30 days after its upload. After that, or from another project or provider, askdare's existing placeholder takes its place.
- That is better than staying: on OpenAI's store an expired file ends the conversation, and in an item store the conversation goes on.
- Moving the bytes into the app's file store (ADR-0037) isn't worth building for files that live 30 days.

### 7. Reasoning and unknown items are left out

| Item at OpenAI | Imported as |
| --- | --- |
| Messages, calls, outputs, page context | The same, as the store maps them for history today |
| `file_search_call`, `web_search_call` | A native item, as live turns store it |
| **Encrypted reasoning** | **Left out.** Replay needs the model family that wrote it, and items don't say. Losing it raises no error (it is what a change of model does today); the first turn after the move costs a cache miss and some quality |
| **Compaction** | askdare never creates one on OpenAI's store. If there is one, the conversation is **refused and reported**: the text before it may be missing, and only the model that wrote it can read it |
| **A call without an output** | The call, plus the output askdare already uses for an interrupted request. An approval card that was open during the move then counts as answered: its tool never ran, and the visitor can ask again |
| Anything else | Left out and counted in the report, so nothing askdare didn't write comes back as model input |

### 8. Retention starts from what we know

- `createdAt` is the source's. `updatedAt` is the last activity the admin store knows, otherwise the time of the import, because OpenAI reports none.
- So an old conversation may live one retention period longer than it should. The other choice, `createdAt`, could delete a conversation somebody is using. Operators who can't accept that pass `--idle-since created`.

### 9. Running it again is the way to resume

- Each conversation is imported whole or not at all, and an ID already there is a no-op. After a crash or an error, run the same command: it goes on where it stopped. There is no state file to lose.
- `--dry-run` reads from OpenAI and reports what would happen. It writes nothing and calls no model.
- The report counts conversations: imported, already there, not found, not askdare's, refused and failed. `--report <file>` writes the outcome per ID. **Neither ever holds content or owners.** Failures give a non-zero exit code.
- In the wrapper, a failed import fails that request with a retryable error. It never starts an empty conversation in place of the old one.

### 10. Slow by default

- The CLI reads 4 conversations at a time, a setting (`--concurrency`, 1 to 16). It honours `Retry-After` and backs off on 429 and 5xx.
- **An estimate, not a measurement:** S7 saw 310 to 675 ms per page of items. With two requests per conversation, 10,000 conversations take around 40 minutes.
- In the app, the first request of a returning visitor waits about a second longer, once.

### 11. The source is deleted only on request, and that isn't erasure

**Recommended:** `--delete-source`, off by default, asks for confirmation (`--yes` in scripts). Until then the operator can still go back.

- **It removes the conversation, not the data.** Afterwards the conversation and its list of items answer 404. But OpenAI keeps the messages: anyone with a key of that project and a message's ID can still read the text (see "What OpenAI's API offers"). askdare has no call that erases them.
- **So nothing may promise erasure:** not the command's name, its confirmation, its report or the docs. The report says "conversation deleted at OpenAI", and the confirmation says that the messages stay readable by their ID.
- **It doesn't delete items one by one.** That costs a request per item and doesn't erase the text either.
- It deletes a source only if every item that should be in the copy is there, and never files that a copy still refers to.
- **Without it, the move isn't finished.** Two conversations exist, and a visitor who deletes a chat after a bulk copy deletes only the new one. The report says how many sources remain. The copies know their original IDs, so `--delete-source` without a list goes through every imported conversation in the store, including those imported on return.
- **The wrapper deletes at both places** when a visitor deletes an imported conversation or a sweep removes it. Otherwise an old handle would import a deleted conversation again. A visitor's delete does the source first, so if OpenAI fails, it can be repeated. A sweep does it afterwards, and logs the ID if it fails.

### 12. Which live conversations go on

| Conversation | After the move |
| --- | --- |
| With a valid handle | Goes on, history included |
| In a live chat with a person, or waiting for one | Goes on: the state is in its notes, and the chat's place in it is an item ID, which is kept |
| Ended by an expired attachment | Can go on again, with a placeholder for the file |
| Handle older than 30 days | Can't be opened, as today. A bulk copy keeps it for review |
| Source deleted after a complete copy, such as by `--delete-source` | Goes on from the copy |
| No copy, and the source deleted or in a project the key can't read | Not found: the visitor starts a new one |

**The order for operators:** create the schema, deploy the new store with the wrapper, wait until no old instance is running, copy in bulk if wanted, delete the sources, and only then, at least 30 days after the switch, remove the wrapper. An old instance that is still running writes to OpenAI, and a turn written there after the import isn't copied. Do all of it **before** turning on ZDR or closing the old project.

### 13. Reading from another project

`openaiConversations()` gets a `baseURL` option next to its `apiKey`. A bot that moves to an EU project (`OPENAI_BASE_URL`) can then still read its conversations from the old global one. The CLI reads `ASKDARE_SOURCE_OPENAI_API_KEY` and `ASKDARE_SOURCE_OPENAI_BASE_URL`, and falls back to the usual variables. A key is never a command-line argument.

## What isn't confirmed

The task checks the last three with a key; the first is a question for OpenAI. None changes the shape of the decision.

- Whether anything erases the messages at OpenAI, such as deleting the project or a request to OpenAI, and whether they are ever deleted by themselves. Until OpenAI answers, the docs say it isn't known.
- The rate limits of the Conversations endpoints.
- That a `file_search_call` read from a conversation can be replayed with `store: false`. If not, it is left out: the citations are already resolved.
- Whether an organisation with ZDR can still read its older conversations.

## Consequences

- A site can launch on the default and move later without losing its visitors' conversations. "Move before launch" stays the advice for a site that must be able to erase what visitors wrote: the move takes conversations along, but doesn't take the originals' text out of OpenAI.
- The hot files stay untouched, so this can be built beside the rest of 0.10.
- askdare gains public surface to maintain, for ADR-0006: `importOnReturn`, `ConversationStore.import`, `ImportedConversation`, `openaiConversations({ baseURL })` and the CLI command with its two variables.
- Postgres sites run `askdare-postgres migrate` once more.
- While the wrapper is on, the app depends on two stores, and an OpenAI outage stops conversations that weren't imported yet.
- Old conversations lose their reasoning, and their links when no index is given.

## Alternatives considered

- **No migration, as today.** Free, and fine before launch. It makes the recommended production setup cost every open conversation, exactly for the sites that have visitors.
- **Only the bulk copy.** Without a list endpoint, most sites couldn't find the conversations their visitors still have open.
- **Only import on return.** Smaller, and it covers every visitor. It leaves no way to finish on a date or to keep older conversations for review. This is the version to ship if 0.10 runs short of time.
- **New IDs with a table of old ones.** The server would have to translate IDs in every route, in `server/handler.ts`, and in the admin records.
- **Changing the Postgres `id` column to `text`.** It rewrites both tables and their keys, under a lock, for a few imported rows.
- **Copying encrypted reasoning.** Its family would be a guess, and a wrong guess sends state the model drops anyway.
- **Deleting the source right after each import.** One bug in the mapping would lose the conversation, and it wouldn't erase the text anyway.
- **Deleting the items first, then the conversation.** This ADR's first draft. The live check showed that the text stays readable all the same.

## Settled with the maintainer (2026-12-25)

Accepted with every recommendation:

1. **Build both ways** (decision 1)? Recommended: yes; import on return first if time is short.
2. **Keep `conv_…` IDs, with an optional `import` in the port** (decisions 2 and 3)? Recommended: yes.
3. **Leave out reasoning and files** (decisions 6 and 7)? Recommended: yes.
4. **Unknown last activity counts as the day of the import** (decision 8)? Recommended: yes, with the stricter flag.
5. **Never delete the source by default** (decision 11)? Recommended: yes, and say plainly that the move isn't finished until it is deleted.
6. **Ship in 0.10?** Recommended: yes, without holding the release for it.

**Corrected after the acceptance, on the same day, with the maintainer's yes.** The accepted text deleted the items first and then the conversation, as if that removed the data. A live check showed that it doesn't. So decision 11 now deletes only the conversation, and nothing promises erasure. The default (never delete) is unchanged.

## Sources

Read on 2026-12-25.

- OpenAI: [Conversations reference](https://developers.openai.com/api/reference/resources/conversations), [Your data](https://developers.openai.com/api/docs/guides/your-data), [Data residency](https://developers.openai.com/api/docs/guides/data-residency), [Rate limits](https://developers.openai.com/api/docs/guides/rate-limits), [Reasoning](https://developers.openai.com/api/docs/guides/reasoning). The methods of the `openai` SDK 7.72.0 match the reference.
- askdare: `conversations/port.ts`, `openai/conversation-store.ts`, `openai/items.ts`, `openai/replay.ts`, `openai/turn-port.ts`, `turn/item-turn.ts`, `security/tokens.ts`, `server/sweep.ts`, `admin/port.ts` and `packages/askdare-postgres/src/conversations/`.
