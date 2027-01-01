# ADR-0044: Live chat after a handoff, and the vendor adapters

- **Status:** Accepted on 2026-12-04 by the maintainer, with every recommendation (see "Settled with the maintainer"). Built by tasks 0.9-h1 to h5, after 0.9-b1 makes room. Decision 9 is amended for HubSpot below ("As built in 0.9-h4"), and decision 8 for Slack ("As built in 0.9-h3"). Decisions 6 and 7 are amended for the lines, footer and faces after the first Slack test ("As built after the first Slack test"). The input checks, the Slack posts, the reads' cost and the kill switch are amended after a security review ("As built after the security review"). The Slack add-on's function was renamed before its first publish ("The API review of 0.9"). Decision 8 gains `slackAvailability`, live chat only while chosen people are active in Slack ("As built in 0.10-l1"). Decisions 5 and 8 gain `handoff.live.wholeConversation`, the earlier messages in the request's thread (task 0.10-l2, in its own section below). Decision 7's budget is amended by [ADR-0049](0049-size-budgets.md): budgets other than the loader's are raised in the pull request that needs them, so h2 makes no room first.
- **Amended by:** [ADR-0054](0054-slack-thread-per-conversation.md) (2026-12-25, not built): with an optional setting, every conversation has a thread, and a person can join without a request (decisions 1, 4, 5 and 8). [ADR-0056](0056-when-nobody-is-available.md) (2026-12-26): what follows a request that nobody joined, and `POST /live`'s answer may carry the site's words (decisions 3 and 6).
- **Date:** 2026-12-04
- **Amends:** [ADR-0030](0030-handoff.md) (decision 8: the bot stops while a person writes; new handoff states; a live channel next to `onHandoff`), [ADR-0033](0033-greeting-and-loader-budget.md) (decision 4: a person's reply reaches the page as `message.received`) and [ADR-0013](0013-browser-events.md) (`message.received` gains `from`).
- **Related:** [ADR-0004](0004-threat-model.md), [ADR-0006](0006-support-matrix-and-versioning.md), [ADR-0022](0022-guardrails-implementation.md) (developer notes), [ADR-0024](0024-conversation-store.md), [ADR-0027](0027-stream-resume.md), [ADR-0028](0028-react-budget-34-kb.md), [ADR-0031](0031-forms-and-leads.md), [ADR-0032](0032-admin-store.md), [ADR-0041](0041-runtime-themes.md) (it takes React room first).
- **Evidence:** a prototype on a local branch, `spike/live-chat-0044`, never pushed or merged. Vendor APIs were checked in their official docs on 2026-12-04 (links in decisions 8 and 9). OpenAI's Conversations API was checked in its OpenAPI spec through the `openaiDeveloperDocs` server on the same day.

## Context

askdare 0.7 hands a conversation to a person one way (ADR-0030): a report goes to a webhook or a mailbox, the person answers by email, and the bot keeps answering. ADR-0030 left two promises for 0.9:
- decision 8: "a setting to stop the bot after a handoff waits for live chat … where it means 'a person is now writing here'";
- ADR-0033 decision 4: "a human's reply in the chat must reach the page as `message.received`, or the badge misses it."

The maintainer chose the adapters on 2026-12-02 (ROADMAP, #300): **Slack with live chat**, **HubSpot and Zendesk one-way**, each creating a ticket. Two-way HubSpot (Custom Channels) and Zendesk (Sunshine Conversations) need paid tiers and stay under Later.

What bounds the design:
- **No open connection between turns.** The chat talks to the server only while a turn streams (ADR-0027). A person's reply arrives whenever the person writes.
- **No database and no pub/sub of askdare's own** (ADR-0003). Conversations live in the app's `ConversationStore` (OpenAI Conversations, Postgres, or memory in tests), and counters in the rate-limit store (memory or Upstash).
- **Serverless hosts.** Vercel and similar hosts run a function per request, up to the route's `maxDuration`. Nothing runs between requests: no timers, no background workers.
- **The client chooses nothing** (ADR-0004), and every rendered text is sanitized.
- **The budgets.** After 0.8, by CI's zlib: 344 B left in the React entry and 292 B in the headless case. ADR-0041 (runtime themes, accepted) takes about 140 B and 45 B of that, leaving about 204 B and 247 B. The loader has 348 B left, and ADR-0041 takes about 141 B of it.

## What the prototype measured

### Bytes

The prototype adds the chat side of live chat to `main`:
- the new handoff states;
- `author` and `name` on history messages;
- `POST /live` read every 3 seconds while a handoff is `waiting` or `live` and the page is visible, slowing to 15 seconds after a minute without a reply, and sending the visitor's text through the same request;
- the person's replies added to the message list;
- `message.received` with `from: 'person'` for each reply;
- a `MessageAuthor` primitive (the person's label) in the default look.

The state line needed no new code: `HandoffStatus` already shows `handoff.<state>`. Texts come from the server's configuration, so they add nothing to the bundles (checked: the default dictionary isn't in `dist/react.js`). Sizes are gzipped, measured with `scripts/react-size.mjs` and `scripts/inline-assets.mjs` on a laptop. CI's zlib compresses about 30 B worse per bundle, so the "left" column uses ADR-0041's CI figures.

| What | `main` | Prototype | Added | Left after ADR-0041 (CI) | Left after both (CI estimate) |
|---|---|---|---|---|---|
| React entry (`react.js`) | 34,343 | 34,680 | +337 | 204 | −133 |
| Headless (`Root` and `useChat`) | 11,966 | 12,243 | +277 | 247 | −30 |
| Embed (`EmbedRoot` and `useChat`) | 12,734 | 13,015 | +281 | 1,412 | 1,131 |
| Iframe app | 44,400 | 44,749 | +349 | 6,177 | 5,828 |
| Loader | 5,284 | 5,289 | +5 | 175 | 170 |

- **The loader's 5 B** is `from: 1` in `embed/host-events.ts`, the loader's allowlist of event fields. That allowlist is typed from `ChatEvent`, so a new field on `message.received` doesn't compile without it. Without the field, the page wouldn't see `from`, but the badge would still count the reply (it counts `outcome: 'completed'`). `embed/loader.ts` itself doesn't change.
- **The prototype is the minimum.** h2 adds the composer's placeholder while `waiting`, the state line's placement and screen reader details. This ADR budgets **+420 B in the entry and +350 B in the headless case** for h2, about 25% over the prototype.

### A lazy chunk is bigger, not smaller

Moving the reading loop into a chunk loaded with `import()` when a handoff becomes `waiting` was measured too. Rolldown then splits the whole entry into an entry chunk and a shared chunk, and the first load grows:

| What | Eager (prototype) | Lazy: first load | Lazy: live chat chunk |
|---|---|---|---|
| React entry | 34,680 | 35,671 (9,508 + 26,163) | 361 |
| Headless | 12,243 | 12,295 (71 + 12,224) | 356 |
| Embed | 13,015 | 13,404 (1,433 + 11,971) | 360 |

`react-size.mjs` counts every chunk, so the lazy variant also fails the check as it is measured today. A lazy chunk is rejected (decision 7).

### Polling against the stores

A test on the spike branch (`src/spike-live/poll.test.ts`) models `POST /live`: one `page({ limit: 20 })` read, then the items after the client's cursor (the ID of the newest item it has seen).
- **Memory store:** 0.053 ms per read on a 200-item conversation. One store call per read, and only new items come back; a quiet read returns nothing.
- **Postgres** (`@boldare/askdare-postgres`): `page()` is one `order by seq desc limit N` query on the conversation's index, so a read costs one indexed query.
- **OpenAI Conversations:** a read is one `GET /conversations/{id}/items` (`order`, `limit` 1 to 100, `after` an item ID; OpenAPI spec, 2026-12-04). It uses no tokens and counts against the project's request rate limit; the spec documents a `429` and no separate limit. Items carry no timestamps, so times go in the notes (decision 3).

At 3 seconds, a visitor in a live chat costs about 20 reads a minute, and about 4 a minute after the backoff. Each read is a function invocation on serverless hosts.

## Decision

### 1. The states and who moves them

A live handoff adds four states after `requested`, beside ADR-0030's six:
- **`waiting`:** the request reached the live channel and nobody has joined yet.
- **`live`:** a person has written in the conversation.
- **`ended`:** the person ended it, or nobody wrote for `idleMinutes`.
- **`missed`:** nobody joined within `waitMinutes`. The request stays in the channel, as a one-way handoff would.

| From | To | Moved by |
|---|---|---|
| `requested` | `waiting` | the live channel's `open()` succeeded (instead of `sent`). A failure goes to `saved` or `failed` as in ADR-0030. |
| `waiting` | `live` | the channel's first inbound message from a person |
| `waiting` | `missed` | `waitMinutes` (default 10) with no person's message |
| `live` | `ended` | the person ends it in the channel (Slack: decision 8), or `idleMinutes` (default 30) with no message from either side |

**Timeouts need no scheduler.** The server checks the times whenever it reads the state: on `POST /live`, on `POST /messages`, on `POST /history` and on an inbound event. If a timeout has passed, it appends the state's note and tells the channel (`close()`). When the visitor has left and the person never writes again, the channel is told on the next inbound event. The adapter then answers in the thread that the chat has ended.

**The visitor** ends a live chat by starting a new conversation, which is the existing action. The old conversation ends at its idle timeout. A visitor's "End chat" button is Later: it costs bytes in the headless case, and a visitor who leaves doesn't press it.

What the visitor sees, as new texts in all seven languages (h2 fixes the wording):
- `handoff.waiting`: "Waiting for a person to join. You can write to them here."
- `handoff.live`: "You're chatting with a person from our team."
- `handoff.ended`: "The chat with our team has ended. I'm back to help."
- `handoff.missed`: "Nobody could join right now. The team has your request and will get back to you if you left a way to reach you."
- `handoff.person`: the label on a person's messages ("Team").

### 2. Turning it on

```ts
defineBot({
  handoff: {
    form: 'handoff',
    content: 'summary',   // what the person sees when the thread opens (ADR-0030)
    live: {
      waitMinutes: 10,    // 1–120: nobody joined → missed
      idleMinutes: 30,    // 1–240: nobody wrote → ended
      names: false,       // show the person's display name instead of `handoff.person`
      limits: { perMinute: 10, perConversation: 200 }, // the visitor's live messages
    },
  },
});

createChatHandler({ bots, liveChannel: slackLiveChannel({ token, signingSecret, channel }) });
```

- **`live: true`** is a shortcut for the defaults. A bot with `live` and a handler without `liveChannel` fails at startup, and `doctor` says so, as for `onHandoff` (ADR-0030 decision 1).
- **One live channel per handler.** The adapter routes bots to channels itself (Slack: `channel` as a string or a function of the bot). A bot without `live` uses `onHandoff` if it is set, and otherwise the live channel's one-way post. So `liveChannel` alone also covers one-way bots.
- **The bot is silent from `waiting` until `ended` or `missed`.** No `stopBot` option: a bot that answers while a person writes, or while the visitor waits for one, makes two voices in one chat. While the bot is silent:
  - the visitor's message runs **no model call** and goes to the channel, stored in the conversation;
  - it is charged no tokens and no bot budget;
  - it has its own limits: `perMinute` per visitor, and per IP grouped by /64 as ADR-0030's are; `perConversation` for the whole live chat; and the bot's `maxInputChars`;
  - over a limit, the chat shows the existing `rate_limited` error.
- **Handoff limits** (ADR-0030 decision 7) count a live handoff when it is accepted, as before. The docs suggest `perConversation: 2` for live bots, so a visitor whose handoff was `missed` can ask again later.

### 3. Where a person's messages live

In the conversation store, so history, reloads, the console and the next model call see them. Every store works unchanged; no port change.
- **A person's message** is an `assistant` message preceded by a developer note: `[askdare:live] person <epoch ms> [picture URL] [name]`: the picture's `https:` URL when the channel sent one and the bot has `names` (decision 6, amended), then the name when `names` is on (at most 64 characters, plain text, never containing `:` or `/`, so it can't read as a URL). Both go in one `append`, so they stay together.
  - The `assistant` role keeps the person's words out of developer authority (unlike a note) and out of the visitor's voice (unlike a `user` message).
  - The note tells the model that a person wrote them, not the model itself.
- **The visitor's message while the bot is silent** is a `user` message preceded by `[askdare:live] visitor <epoch ms>`.
- **State changes** are notes too: `[askdare:live] waiting|live|ended|missed <epoch ms> [target]`, with fixed sentences as in ADR-0030. For example, `ended`: "The person from the team finished the chat; you answer again. Do not repeat what they said." `waiting` carries the channel's `target` (decision 5). The latest note gives the state, and its time drives the timeouts, since OpenAI's items carry no time (`at` is 0).
- **On OpenAI Conversations** the items go through `POST /conversations/{id}/items`, which takes up to 20 input items per call, `assistant` messages included (spike S7 did the same). It refuses an append while the conversation is locked by a running response. That happens when the model's `handoff` call is still streaming its last words as the person replies. The inbound side therefore retries the append with backoff for up to 20 seconds (decision 5). On item stores, a `VersionConflictError` gets the same retry (0.8.x-p4 fixes the related turn-side conflict).
- **History** returns a person's message as `role: 'assistant'` with `author: 'person'` and, when `names` is on, `name`. It has no feedback handle, citations or reply options: a visitor doesn't rate a person's message. The notes themselves aren't shown.
- **What the model reads after `ended`:** the live transcript, between the notes, at normal input cost. Long live chats grow the context. Item stores compact as ADR-0029 says, and `docs/costs.md` mentions it.

### 4. Getting replies to the widget: polling `POST /live`

**Recommended: polling.** While the latest handoff is `waiting` or `live`, the chat posts `POST /live` every 3 seconds, and every 15 seconds after 20 quiet reads in a row (about a minute). It reads only while the page is visible (`visibilitychange`), resumes when the page shows again, and stops when the state ends or the chat stops. The visitor's own message goes through the same request (`text`), so live chat has one endpoint and one loop.
- **Several instances:** each read takes the newest page of the conversation store and returns the person's messages after the client's cursor. The store is the shared truth, so no pub/sub is needed.
  - This holds for every store that is shared: OpenAI Conversations, Postgres, any `ConversationStore` add-on.
  - It doesn't hold for the memory store across instances, which already can't serve several instances, and `doctor` warns about it in production (0.8.x-p1).
- **The cost per live visitor** is at most about 20 reads a minute. That is one indexed query (Postgres), a map lookup (memory) or one `GET` with no tokens (OpenAI) each, plus a function invocation on serverless hosts. It lasts only while a person is asked or writing and the page is visible.
- **Latency:** a reply shows within 3 seconds while the chat is active, and within 15 after a quiet minute. That is acceptable for a person typing in Slack.

A held SSE stream was considered and not chosen (see "Alternatives"). Without pub/sub, the server would still read the store in a loop, only inside a function held open up to `maxDuration`, which serverless hosts bill by duration. It would also need reconnects, and proxies that buffer streams break it. Polling can later shorten to long-polling (holding a read up to about 20 seconds) without a protocol change beyond an optional `wait` field.

### 5. The live channel port

One-way adapters stay plain `onHandoff` functions (ADR-0030 decision 5). HubSpot and Zendesk are those (decision 9). A live channel adds an inbound side:

```ts
interface LiveChannel {
  /** The route segment: `POST <basePath>/handoff/<name>`. `[a-z0-9-]{1,32}`. */
  readonly name: string;
  /**
   * Posts the request. With `ref`, it opens a live chat and must carry `ref` so that every inbound
   * event about it can hand it back. Without `ref`, it is a one-way post. Resolves to the channel's
   * own target for later `send` and `close` calls (Slack: channel and thread). Throws on failure.
   */
  open(report: ChatHandoffReport, live?: { ref: string; signal: AbortSignal }): Promise<string>;
  /** Posts the visitor's message to the target. */
  send(target: string, message: { text: string; at: number }, signal: AbortSignal): Promise<void>;
  /** Tells the person it ended: `person`, `idle`, `missed`, or `gone` (the conversation was deleted). */
  close(target: string, reason: LiveEndReason, signal: AbortSignal): Promise<void>;
  /**
   * Verifies an inbound request (signature, timestamp) and parses it. Returns the response for the
   * vendor (Slack's URL challenge, an acknowledgement) and the events to apply.
   */
  receive(request: Request): Promise<{ response: Response; events: readonly LiveEvent[] }>;
}

type LiveEvent =
  | { kind: 'message'; ref: string; id: string; text: string; name?: string }
  | { kind: 'end'; ref: string; id: string };
```

- **How an inbound event finds its conversation:** askdare gives `open()` a **sealed reference**, `ref`. It is a JWE like the resume token (ADR-0004: `dir` + A256GCM, keys from `CHAT_SECRET` by HKDF, its own `typ`, `aud` = the bot, 30 days, rotation through `CHAT_SECRET_PREVIOUS`). It carries the conversation ID and the handoff's `id`.
  - The channel stores it where its vendor hands it back, and askdare stores no mapping. Slack puts it in the request message's `metadata` (decision 8).
  - An event whose `ref` doesn't open, or whose conversation is gone, is acknowledged and dropped. The channel is told `gone` once, so the person learns the visitor left.
  - The reference is encrypted, so the conversation ID never reaches the vendor in clear.
- **The inbound route** `POST <basePath>/handoff/<name>` has none of the browser endpoints' checks (origin, access token): the vendor calls it, and only `receive` authenticates it.
  - The body is capped at 64 KB, and requests are rate-limited per IP.
  - It answers within the vendor's deadline (Slack: 3 seconds). `receive` and the acknowledgement run first; appending and the timeouts run after the response through `waitUntil` or `after()`, with the append retry of decision 3.
  - **Replay:** the vendor's timestamp window (Slack: 5 minutes, checked in `receive`), and each event's `id` claimed once for 10 minutes in the rate-limit store. That is the same one-time claim forms use (`claimForm`), shared across instances with Upstash.
- **Public (ADR-0006):** `LiveChannel`, `LiveEvent`, `LiveEndReason` and the `liveChannel` option of `createChatHandler`, from `@boldare/askdare/next`; `handoff.live` and its types in `defineBot`; `memoryLiveChannel()` in `@boldare/askdare/testing` for apps' own tests and h1's. Sealing and opening `ref` stay internal: a channel treats `ref` as an opaque string.

### 6. The protocol (additive in version 1)

Each goes into `docs/protocol.md`, with fixtures (`protocol-0.9.test.ts`, on the model of `protocol-0.7.test.ts`):
1. **`HandoffState`** gains `waiting`, `live`, `ended` and `missed`: in the `handoff` event, in `POST /handoff`'s and `POST /forms`'s answers, and in history's `handoff.state`. An old client shows an unknown state as nothing, as it ignores unknown values.
2. **History messages** gain `author?: 'person'` and `name?: string` (1 to 64 characters, plain text).
3. **`POST /live { botId, resumeToken, after?, text? }`**, with the access token, the resume token owning the conversation, and the same-origin checks every endpoint has. It answers `200 { state, messages, after? }`:
   - `messages` holds only the person's messages after `after`, as history messages. The visitor's own messages aren't echoed back.
   - `after` is the newest item's ID, opaque to the client.
   - `text` is the visitor's message, sent to the channel and stored, answered without a turn.
   - In a state other than `waiting` or `live`, it answers the state and no messages, and refuses `text` with `409`.
   - `404` for a bot without `live`; `429` for its burst limit.
4. **`POST /messages` while `waiting` or `live`** answers `409` with a new error code (h1 names it, for example `live_chat`), so an old client gets an error instead of a model answer.
5. **The browser event `message.received`** gains `from: 'person'` for a person's reply, with `outcome: 'completed'`, `durationMs: 0` and `citations: 0`. The bot's answers carry no `from`. The loader's field allowlist gains `from` (decision 7).
6. **The inbound route** `POST <basePath>/handoff/<name>` is the channel's, not the chat's, and is documented with the adapter.

### 7. The chat and its budget

- **A person's message** renders in the message list with `data-author="person"` and a label (`MessageAuthor`, part `author`: the name or `handoff.person`). Its text goes through the same Markdown renderer and sanitizer as answers, with the same link allowlist. "Sanitized like model output" then costs no extra code, where a plain-text branch would. The adapter turns its vendor's formatting into plain Markdown (Slack: decision 8).
- **The state line** is the existing `HandoffStatus` with the new texts. While `waiting`, the composer's placeholder becomes `handoff.waiting`, so the visitor knows they can write.
- **A person's reply** is announced once to screen readers, as answers are, and never moves focus. It emits `message.received` with `from: 'person'`. The loader's badge counts it with no change to `embed/loader.ts`. The loader's field allowlist, `embed/host-events.ts`, gains `from` (+5 B, measured). h2 makes that one-line change after r1c, which owns the loader in 0.9.
- **The budget: b1 makes room first; no lazy chunk; no budget raise.**
  - Added by h2 (estimate): +420 B in the entry and +350 B in the headless case. ADR-0041's React part adds +140 B and +45 B. ADR-0028 wants about 100 B of headroom for `marked` patches in the entry.
  - **b1 frees at least 350 B in the React entry and 200 B in the headless case**, measured on CI from 0.8's 344 B and 292 B left. That is 140 + 420 + 100 − 344 ≈ 316 B and 45 + 350 + 50 − 292 ≈ 153 B, rounded up.
  - If b1 can't reach that with the same behavior, it stops and says so with the numbers. A budget raise then needs its own ADR under ADR-0028, as decision 3 there says.
  - A lazy live chat chunk is rejected: measured, it makes the first load larger in every case.

### 8. Slack: a channel per bot, a thread per conversation

Checked in Slack's docs on 2026-12-04.
- **Each team creates its own internal app** from a manifest in the docs, so there's no Marketplace listing.
  - **Scopes:** `chat:write`, `channels:history` (or `groups:history` for a private channel) and `reactions:read`.
  - **Events:** `message.channels` (or `message.groups`) and `reaction_added`, at the Request URL `<basePath>/handoff/slack`.
  - Internal apps keep Tier 3 for `conversations.history` (50+ requests a minute). The 2025 cut to 1 request a minute applies to commercially distributed apps that aren't in the Marketplace ([changelog 2025-05-29](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)).
  - Socket Mode needs a long-lived process, so it doesn't fit serverless hosts, and Request URLs do.
- **Opening:** `chat.postMessage` posts the report to the bot's channel, as plain text with the report's content level. `metadata` is `{ event_type: 'askdare_handoff', event_payload: { ref } }`.
  - Slack says metadata is readable by any member of the workspace. `ref` is encrypted, and the payload holds nothing else.
  - The message's `ts` is the thread, and `target` is `<channel>:<ts>`.
  - The adapter then posts the instructions in the thread: "Reply in this thread to chat with the visitor. Only text reaches them: files, edits and deletions don't. React with ✅ to any message here to end the chat."
  - [`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage), [message metadata](https://docs.slack.dev/messaging/message-metadata)
- **The visitor's messages** go to the thread with `chat.postMessage` (`thread_ts`), within Slack's limit of about 1 message per second per channel. A `429` gets one retry after its `Retry-After`, within the request's deadline; otherwise the visitor sees a delivery error and can resend.
- **Replies:** `message` events in a thread (`thread_ts` ≠ `ts`).
  - Slack documents that `message_replied` events lack their `subtype`, so the adapter detects replies by `thread_ts`.
  - Events with `bot_id` are skipped, the adapter's own posts among them. So are edits, deletions and other subtypes, and files: a person's file isn't forwarded, and the adapter answers in the thread that files don't reach the visitor.
- **Finding the `ref` for a reply:** a reply's event doesn't carry its parent's metadata. The adapter reads the parent once with `conversations.history` (`latest` = `thread_ts`, `inclusive`, `limit: 1`, `include_all_metadata`) and keeps `thread_ts → ref` in a small per-instance cache. This is one read per thread per instance, not polling. `conversations.replies` is never used to poll; see Ending for its one use.
- **Ending:** a ✅ (`white_check_mark`) reaction on any message of the thread, from `reaction_added`. That event carries no `thread_ts`, so for a message the instance hasn't seen the adapter reads its thread's parent once with `conversations.replies` (`limit: 1`, same `*:history` scope) and checks it as a request below. *Amended after the first Slack test: people reacted to the message they were answering, not to the request.*
  - Slash commands can't be run in threads and don't carry a `thread_ts` ([slash commands](https://docs.slack.dev/interactivity/implementing-slash-commands)), so they can't end a specific chat.
  - A keyword reply ("end") was rejected: it is easy to type by accident.
- **Verification:** `X-Slack-Signature` is `v0=` plus HMAC-SHA256 with the signing secret over `v0:<timestamp>:<raw body>`, compared in constant time. Timestamps more than 5 minutes off are refused. The URL verification challenge is answered after the signature check.
  - Slack retries up to 3 times when it gets no 2xx within 3 seconds; the claimed `event_id` drops the duplicates.
  - [Verifying requests](https://docs.slack.dev/authentication/verifying-requests-from-slack), [Events API](https://docs.slack.dev/apis/events-api/)
- **Text, both ways:**
  - **Into Slack:** the visitor's text is escaped (`&`, `<`, `>` only, as Slack documents), which makes `<!channel>`, `<!here>` and `<@U…>` inert. It goes with `parse: 'none'`, `mrkdwn: false` and no `link_names`, and is cut at 4,000 characters ([formatting](https://docs.slack.dev/messaging/formatting-message-text)).
  - **Out of Slack:** Slack's mrkdwn becomes the chat's Markdown, at most 4,000 characters: bold, italic, strikethrough, code, quotes and lists where Slack formats them. `<url|label>` becomes `[label](url)` for http(s) and mailto only, and `<url>` becomes the URL; a label that reads as another address shows the address instead, and a link never becomes an image. User, channel and special mentions become plain text. Slack's `&amp;`, `&lt;` and `&gt;` are decoded. Everything else is escaped, so it shows as typed, and the chat's sanitizer still applies. *Amended after the first Slack test, which showed Slack's own marks in the chat.*
  - With `names: true`, the adapter reads the person's full name (`real_name`, else the display name) with `users.info`, which needs `users:read`, and caches it per instance.

### 9. HubSpot and Zendesk: one-way tickets

Both are plain `onHandoff` transports (ADR-0030 decision 5), written with `fetch` and no vendor SDK. Each throws on failure, so the handoff ends `failed`, or `saved` through `onLead`, within ADR-0030's ten seconds. The report carries the contact, the reason, the bot, the language and the content the bot allows (`none`, `summary`, `transcript`), in a plain-text description.

**HubSpot** (checked 2026-12-04):
- **API:** `POST /crm/objects/2026-09/tickets` ([create a ticket](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/tickets/create-ticket); dated versions ship in March and September with 18 months of support).
  - **Properties:** `subject`, `content`, `hs_pipeline` and `hs_pipeline_stage` (internal IDs; the default pipeline when omitted), and `hubspot_owner_id` when `owner` is set.
  - **The contact:** upserted by email (`POST /crm/objects/2026-09/contacts/batch/upsert` with `idProperty: 'email'`), then associated inline with association type 16, ticket to contact.
- **Idempotency:** HubSpot has no idempotency header.
  - The report's `id` goes in a ticket property created with `hasUniqueValue: true` (`askdare_handoff_id`), which `doctor` checks. A retry then fails as a duplicate, and the adapter treats that as success.
  - h4 verifies that unique values work on tickets and what the duplicate error looks like. If they don't, it searches by the property before creating.
- **Authentication:** a **service key** (Bearer), which HubSpot recommends now that legacy private apps can't be created (since 2026-10-26 for existing accounts; existing private app tokens keep working, and the same adapter takes either) ([sunset](https://developers.hubspot.com/changelog/legacy-private-app-creation-sunset), [service keys](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys)).
  - **Scopes:** `tickets` (or `crm.objects.tickets.write`), `crm.objects.contacts.read` and `crm.objects.contacts.write`.
- **Plans:** the scopes are available on any account, the free CRM included. **Rate limits:** 100 requests per 10 seconds on Free and Starter.
- **Later:** two-way chat through Custom Channels. Its scopes are listed for Sales or Service Hub **Enterprise** (the brief assumed Professional), and it needs an OAuth app.

**Zendesk** (checked 2026-12-04):
- **API:** `POST /api/v2/tickets` ([tickets](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/)).
  - `requester: { name, email }` from the report's contact, which creates the user depending on the account's settings.
  - `subject`, a `comment` with the plain-text `body`, `external_id` (the report's `id`, for people to search), `tags` (default `askdare`, plus the reason), and `group_id`.
  - Without a contact, the ticket's requester is the authenticated agent, and the docs say so.
- **Idempotency:** an `Idempotency-Key` header with the report's `id`. A repeat within 2 hours returns the first ticket ([introduction](https://developer.zendesk.com/api-reference/ticketing/introduction/)), which covers ADR-0030's retries.
- **Authentication: OAuth client credentials, not an API token.** Zendesk deprecated API tokens:
  - accounts created since 2026-07-28 can't use them;
  - new tokens are blocked since 2026-10-27;
  - all tokens stop working on 2027-04-30 ([announcement](https://support.zendesk.com/hc/en-us/articles/10840968198042)).

  The adapter takes `clientId` and `clientSecret` of a confidential OAuth client with the `tickets:write` scope (and `users:write` if requesters must be created). It exchanges them for a token (default 30 minutes; no refresh token) and caches the token per instance until shortly before it expires ([OAuth migration](https://developer.zendesk.com/documentation/authentication/oauth-migration/)). Zendesk attributes the tickets to the agent who created the client, so the docs recommend a dedicated agent with a restricted role.
- **Plans:** ticket creation through the API works on every plan, Support Team and Suite Team included. **Rate limits:** 200 requests a minute on Team plans.
- **Later:** two-way chat through Sunshine Conversations, included from Suite Professional.

### 10. Packages: one add-on per vendor

`@boldare/askdare-slack`, `@boldare/askdare-hubspot` and `@boldare/askdare-zendesk`, like the other add-ons (`-s3`, `-postgres`, `-upstash`).
- Each vendor's API changes on its own calendar (HubSpot's dated versions, Zendesk's token sunset, Slack's rate limits), and a fix ships for that vendor alone.
- An app installs only the vendor it uses. Each is small, written with `fetch` and `node:crypto`, with no vendor SDK.
- Each peers on `@boldare/askdare` and imports only its public API, so a gap in the port becomes a core change (h1), not a private import.
- First releases by hand, per `RELEASING.md`.

### 11. The admin console

- **The review** (ADR-0032) shows a person's messages with their label and the live state lines, rebuilt from the notes as history is.
- **The dashboard's handoff counts don't change.** A live handoff counts once as delivered (`sent`) when it reaches `waiting`. Live, ended and missed aren't counted apart: they would need a new record kind, and "handoff and lead records in the admin store" is already under Later.

### 12. The threat model

New rows in `THREAT_MODEL.md` (numbers continue from T45):
- **T46, forged inbound events** (`POST <basePath>/handoff/<name>`). Defenses:
  - `receive` checks the vendor's signature (Slack: the signing secret's HMAC, constant-time) and timestamp window;
  - each event `id` is claimed once for 10 minutes;
  - the body is capped at 64 KB, and requests are rate-limited per IP;
  - the conversation is found only through `ref`, sealed with `CHAT_SECRET` under its own `typ`, so a reference can't be forged or pointed at another bot.

  What's left: anyone with the signing secret and a `ref` (any workspace member can read the request message's metadata) can write into that conversation as the team.
- **T47, a person's text reaching the visitor.** It is rendered through the answers' Markdown sanitizer (no raw HTML, the link and image allowlists) and cut at 4,000 characters. Vendor markup is converted to plain Markdown first. What's left: a team member can send the visitor a link from the allowlist, as the bot's knowledge can.
- **T48, the visitor's text reaching the team's tool.** Defenses:
  - mentions and markup are escaped (Slack: `&`, `<`, `>`; no `link_names`; `parse: 'none'`);
  - live messages have their own per-visitor, per-IP and per-conversation limits, since each costs a person's attention;
  - nothing a visitor types goes into a vendor field other than the message text and the report's documented fields.

  What's left: visitor messages, contact details and the allowed content stay in Slack, HubSpot or Zendesk under that tool's retention. `docs/privacy.md` lists what each adapter sends, and the status line tells the visitor a person reads the chat.
- **T49, vendor credentials in the app's environment.** The Slack bot token, Slack signing secret, HubSpot service key and Zendesk OAuth client are each read from the environment, use the fewest scopes, and appear in no log, error or report. Zendesk's tickets act as the client's agent, so the docs recommend a dedicated, restricted agent. What's left: a leaked Slack token can post wherever the bot is a member, a leaked HubSpot key can read and write contacts, and a leaked Zendesk client can create tickets.

### 13. What stays out

Typing indicators, files in live chat (either way), several people in one conversation, transferring between people, read receipts, a visitor's "End chat" button, push notifications to a closed tab, and business hours beyond `available()`. Two-way HubSpot and Zendesk are under Later (decision 9).

### 14. Order of work in 0.9

- **h4 and h5** (HubSpot, Zendesk) need nothing from h1: `onHandoff` exists since 0.7. They start once this ADR is accepted, on `release/0.9`, in the Add-ons lane.
- **h1** (server) after r1a (`bot/define-bot.ts`, `server/handler.ts`) and e1 (`protocol/*`), with 0.8.x-p1 and p4 merged in.
- **h3** (Slack) after h1.
- **h2** (chat) after h1, b1 and r1b. It changes `embed/host-events.ts` after r1c.

## As built in 0.9-h4

Amended on 2026-12-14 (task h4, the HubSpot add-on), where the code differs from or adds to decision 9:
- **`doctor` doesn't check the property.** Core has no check for an `onHandoff` transport, and h4 doesn't change core. The add-on's README says how to check the property by hand. A `doctor` hook for transports in core is a follow-up, which h5 needs too. Built on 2026-12-24: an `onHandoff` transport may have `diagnose({ signal })`, as the stores do, and `doctor` shows up to three of its findings for each bot that uses it. HubSpot's reads the property (it exists, with unique values) and so proves the key; Zendesk's asks for a token, which proves the subdomain, the client and its scope. Neither creates a ticket. The pipeline, the status, the owner and Zendesk's group aren't checked.
- **`hs_pipeline` and `hs_pipeline_stage` are always sent:** `pipeline` and `stage`, or `0` and `1`, HubSpot's original pipeline and its first status. API version 2026-09 refuses a ticket without both (live run, 2026-12-15). `pipeline` without `stage` is refused when the transport is created, since each pipeline's statuses have their own IDs.
- **The first contact upsert writes only the email.** An upsert overwrites what it writes, so a name or phone from the form could change another person's record when a visitor types their address (T48). The other contact details go only into the ticket's description.
- **A legal basis only for a new contact.** With data privacy settings on (the default for EU accounts), 2026-09 refuses to create a contact without `hs_legal_basis` (live run, 2026-12-15). The add-on then sends a second upsert with the `legalBasis` option, so the legal basis never reaches an existing contact. Without the option, the ticket goes without a contact, with the email in its text: the legal basis is the site owner's decision.
- **A duplicate** is a `409` that names `askdare_handoff_id` or has the category `OBJECT_ALREADY_EXISTS`, or a `400` that names the property and says "already has that value". Either counts as delivered. A `400` that names the property with `PROPERTY_DOESNT_EXIST` throws a fixed message that says to create it. These shapes come from HubSpot's docs and community reports. A live run on 2026-12-15 confirmed the duplicate: the same report sent twice resolved as delivered, and one ticket was left.
- **The search before creating is not built.** Unique values work on tickets, as that live run showed, so it isn't needed.
- **Only a `429` is retried,** once, after a second, within a budget of 9 s from the call's start. Each request has at most 4 s. A network error, a timeout, a redirect or any other status throws without a retry.

## As built in 0.9-h5

Amended on 2026-12-16 (task h5, `@boldare/askdare-zendesk`), where the code differs from or adds to the decision above. Live tests on a Zendesk trial on 2026-12-15 and 2026-12-16 settled what the docs left open:
- **Decision 9, the scope:** the add-on asks for `tickets:write` only, which was enough for Zendesk to create a requester it didn't know yet. Zendesk creates requesters depending on the account's settings, so the README says to allow `users:write` too if new visitors' tickets fail with a `403`.
- **Decision 9, the token:** `expires_in` is in seconds. A request for 1800 got 1800, and 1799 on some runs.
- **Decision 12, T48, the note:** it goes as the comment's `body`, as plain text. With a requester, Zendesk showed the note as plain text, so it goes as typed: escapes there only added backslashes, and a Markdown link or image stayed text with its address. Without a requester (a second live test, 2026-12-16, with the contact email `a,b@example.com`, which core's form accepts and the transport refuses), the ticket belongs to the OAuth client's agent and Zendesk renders the note as Markdown: `[text](url)` became a clickable link reading "text", and `**text**` became bold. So on that path the add-on escapes everything the visitor, the model or the signed-in user supplied, which showed the text as typed with no visible backslashes. The bot ID, the language, the form's field names and the IDs match fixed patterns and aren't escaped. The note's last line tells a missing address from a refused one.
- **A `422`:** the error names `groupId` only when the app set it, and otherwise says to check the ticket's fields and the account's state. The trial, locked by Zendesk's anti-fraud check after sign-up, answered every ticket with `422 RecordInvalid`.

## As built in 0.9-h1

Amended on 2026-12-19 (task h1, live chat on the server), where the code differs from or adds to the decisions above:
- **Decision 5, the port: every `LiveEvent` carries `target`,** the channel's own target of the thread it came from (Slack: `<channel>:<thread_ts>`). Without it, an event whose `ref` doesn't open couldn't be answered with `close(target, 'gone')`, and an event couldn't be told from one of an older chat of the same conversation. An event applies only while the conversation's latest live note is `waiting` or `live` with the same target. h3 fills it from the event's thread.
- **Targets** match `[A-Za-z0-9._:-]{1,128}`; `open()` resolving to anything else is a failed delivery, since the target is stored in the conversation's notes.
- **The model's call writes the `waiting` note once the turn's items are stored,** before `message.end`: during the turn, the note would land between the model's call and its output, or while OpenAI holds the conversation. An inbound event that finds no note for its chat keeps trying until its reference is as old as the bot's turn deadline plus a minute (a reply can come while the turn still runs), and is then closed as `gone`.
- **One writer at a time:** for a bot with live chat every turn holds the conversation, and so do the visitor's button and the handoff form while they open a chat and note it. Pressed while a turn runs, they answer `429` (`rate_limited`) and open nothing, so a turn's items can never land after a chat's `waiting` note and hide it. A turn that gets the hold reads the live state again, since a chat may have opened since the check before the stream; one that has opened ends the stream with a single `error` event with `live_chat`. A turn conflicting with a live note that landed meanwhile fails as busy, as with any other writer.
- **Timeouts against the version read:** the `missed` or `ended` note of a timeout is appended with the version its scan read, and read again on a conflict, so a person who joins between the read and the note isn't ended. OpenAI's store keeps no versions, so there that race stays open: a person who writes within the same moment can find the chat ended, and is told `gone`.
- **Long chats stay within reach:** a scan reads at most 1,000 items back to the chat's state note, so a write past 200 items copies the note forward, unchanged, with its message. Amended on 2026-12-24 (the security review of 0.9): a visitor's write reads the note again after `send()` and copies it only while that chat goes on, against the version it read. Before, a chat that ended while the channel took the message came back to `live`. OpenAI's store keeps no versions, so there a moment between that read and the append stays open. A scan that reads 1,000 items of a live chat without reaching a state note fails closed: the bot stays silent, the button opens no other chat, `POST /live` answers `live` and can't send (`502`) until the person's next message notes the chat again with its target; quiet for `idleMinutes`, it ends.
- **`receive` returns `{ response, events }` inline,** and askdare checks each event again (shape, ID and target patterns, a JWE-shaped `ref`, `text` cut at 4,000 UTF-16 code units, as the protocol's schemas count, `name` reduced to letters, digits, spaces and `.'’-` on one line of at most 64), applying at most 20 a request. A `receive` that throws or takes over 10 seconds answers a bare `401`.
- **The reference** also carries its issue time, which `openLiveReference` returns; nothing else of it is used.
- **`POST /live` refuses `text` outside `waiting` and `live` with the code `live_chat`** too, so one code means "the live chat's state doesn't allow this". The code has no text key: the chat shows the live state instead (h2 adds texts if it needs them).
- **A visitor's button or a handoff form while a chat is `waiting` or `live`** answers the current state and opens no second chat; the form's details are noted, as sent.
- **Reads stay cheap on long chats:** each instance remembers the newest state note it read per conversation, and the newest item then, so a poll with a cursor reads one page; the store stays the truth, as a newer state note from any instance is met first.
- **History:** a page shows only one chat as going on, the newest; an older one shown as `waiting` or `live` is shown `ended`, and the newest takes the state the server read, or `ended` when no chat is going on, so a chat whose notes are on a newer page than its request still shows right. A long chat can push its request off the latest page; the client then learns the state from `POST /live`.
- **Decision 6.1 does not hold for 0.8 clients:** their validator refuses a whole history page with an unknown `handoff.state`, and `POST /handoff`'s and `POST /forms`'s answers with one, rather than showing the state as nothing. `protocol-0.9.test.ts` pins it and `docs/protocol.md` says so. Only clients older than the server see it: a cached widget during a deploy, or an app on an older `@boldare/askdare-client`.
- **The admin console** shows a person's messages labelled "Team" (with the name when it was kept) and the new states under the answer; in a review from transcript records, a person's messages follow the record of the answer before them. The visitor's live messages show only in a review from the conversation store's history.

## As built in 0.9-h2

Amended on 2026-12-20 (task h2, live chat in the chat), where the code differs from or adds to the decisions above:
- **Decision 7, the bytes:** with ADR-0049's budgets, h2 added 1,041 B to the React entry, 796 B to the headless case and 819 B to the embed case, more than the +420 and +350 B estimated. Besides the prototype's minimum it aborts its `/live` reads on `stop()` and on a new conversation, announces every reply of a read, reads a long chat's state on load, sends a message that came after the chat ended to the bot, puts one that couldn't go out back in the message field and checks that a person's message carries text only, as the server's schema does.
- **Reading on load:** when the latest history page has no handoff state and older pages exist, a chat whose bot shows "Talk to a person" reads `POST /live` once. That read takes the state and the cursor; its replies are older than the page unless the page shows one of them, so then only the replies after it are added, and otherwise none (they show with the older pages, once). A live state with no handoff shown goes on the latest answer or reply, never on the visitor's own message; `ended` or `missed` with no handoff shown changes nothing. A bot with live chat and `button: false` gets the state with the visitor's next message (the `409` below).
- **A `409` with `live_chat` on `POST /messages`** sends the same message through `POST /live`. The refused turn fires no `error` and no `message.received`, and shows no error: the message did go out, to the person.
- **A message sent after the chat ended:** for up to one read interval the chat still shows a person writing. When `POST /live` answers `409` to the visitor's message, the chat reads the state (now `ended`) and sends the message to the bot as a normal turn, so it gets an answer. Any other failure (a `502`, no connection) takes the message out of the conversation and puts it back in the message field, unless the visitor typed something else meanwhile, with the error shown: nothing was stored, so a reload wouldn't show it either.
- **Files** stay in the message field while a person is asked or writing, and a message of files alone can't be sent then (decision 13).
- **Screen readers** hear each reply once, as "name: text" from the rendered Markdown, all the replies of one read together; the same words as the previous reply are announced again. Checked by tests of the live region, not with VoiceOver by hand.

## As built in 0.9-h3

Amended on 2026-12-20 (task h3, `@boldare/askdare-slack`), where the code differs from or adds to decision 8. Slack's docs were checked again that day and match it. The first live run came a day later ("As built after the first Slack test"):
- **A request counts only if this app posted it.** Any app can post message metadata, and any member can read a reference. So a reply or a ✅ applies only when the thread's top-level message, read with `conversations.history`, has exactly the thread's `ts`, the event type `askdare_handoff`, and the `app_id` (or `bot_profile.app_id`) that the event names as `api_app_id`. The lookup is kept per instance for that thread, and a thread that isn't a request is remembered as such, so other threads in the channel cost one read each.
- **A failed lookup asks Slack to retry.** A network error, a timeout, a `429` or a `5xx` from `conversations.history` makes the route answer `503` with no events, so Slack sends the event again (its retries carry the same `event_id`). A refusal for good, such as `missing_scope` or `not_in_channel`, is acknowledged and dropped, and logged once per Slack error code as a warning with the method, the code and a hint (no token, channel, text or person), so a setup mistake doesn't silently make replies do nothing. `receive` gives Slack's calls about 2.2 seconds in all, within Slack's three.
- **Only files get an answer in the thread.** Edits, deletions and other subtypes are dropped silently: `message_changed` also comes for Slack's own changes, and answering it could loop. A `thread_broadcast` (a reply also sent to the channel) counts as a reply. The instructions say edits and deletions don't reach the visitor. The answer is posted once per `event_id` an instance has seen, so a retry after a `503` (nothing posted yet) answers, and a retry of an event already answered doesn't.
- **No unfurling:** every post also sends `unfurl_links: false` and `unfurl_media: false`, so Slack fetches no address a visitor typed. `link_names` is never sent.
- **The request holds no conversation ID,** only the sealed reference in its metadata, and keeps within 4,000 characters so Slack never splits it: a transcript's oldest messages are left out first. A one-way post ends with a line saying replies there don't reach the visitor.
- **Only a bot token.** A user token's posts carry no `bot_id`, so they would come back as a person's replies; `slackLiveChannel` refuses a token that doesn't start with `xoxb-`.
- **Mentions without a label** become `@someone`, `#channel` or `@group`; with one, its text. A link becomes `[label](url)` only for http(s) and mailto; another scheme leaves its label.
- **Names:** `profile.real_name`, else `real_name`, else `profile.display_name` (amended after the first Slack test: display names are often handles), kept per instance for an hour; a failed `users.info` sends the message without a name.
- **A `429`** gets one retry after `Retry-After` in `open`, `send` and `close` alike, when the wait and half a second more fit in the call's nine seconds. If the instructions fail after the request was posted, `open` still resolves: the thread works without them.

## As built after the first Slack test: lines, footer and faces

Amended on 2026-12-21, after the maintainer tried live chat in Slack, where the chat's look and the protocol differ from decisions 6 and 7 and from h2.

**What that test covered:** a real Slack workspace, by hand. A handoff request was posted to the channel, and the person's reply in the thread reached the visitor's chat. A ✅ reaction was tried and led to fixes.

**The round trip before 0.9's release** (2026-12-24, the built site through a tunnel, on OpenAI's conversation store, `names` and `avatars` on) passed:

- The request reached the channel, and `<!channel>` in the visitor's text and form stayed text. The visitor's two-line message stood in a quote under **Visitor**.
- A person's reply reached the chat within seconds, with full name, picture, bold text and a link. A mention of another person or app showed as "@someone".
- The server was restarted in the middle: the next reply still arrived, and the reloaded chat had the whole conversation.
- A ✅ on the request brought the assistant back, and the next answer used what the person had said, though it also credited the person with a detail from its documents. A reply after the end got the sentence that it no longer reaches the visitor.
- A chat that nobody joined showed so after a reload.

Not tried in this run: a file or an edited reply in the thread.

- **Each change is a line in the conversation,** where it happened, in place of the status under the answer that asked, which changed in place and lost the order of events. `waiting` says "You asked to talk to a person…", `live` "Anna joined the chat." before the person's first reply, `ended` "Anna left the chat. The assistant is back." after the chat's last message, and `missed` as before. The line is a plain `p` (`notice`) with a `time`, not a `status`: `Messages`' one announcement reads new lines in order with the replies they came with, and focus never moves. `HandoffStatus` keeps a one-way handoff's outcome only.
- **The lines are kept in the history (decision 6, amended):** any history message may carry `notices` (`{ state, at, name? }`, at most 8), read by the server from the state notes after that message. A long chat's copied note (same state and time, with a message) gives no line, nor does a `waiting` note older than a `live` one already seen. A reload shows the same lines in the same places, once. `POST /live` is unchanged: the client adds a line when it sees a state change, with its own clock, so its time may differ from the stored one by a read interval until the next history load. A state the client never saw change (a reload, another tab) gives no line until the history brings it.
- **Names in lines** follow `names`: the person who wrote first after `live`, and who wrote last before `ended`. An idle timeout also reads as the person leaving; the notes keep no reason, and the visitor needs none.
- **The footer:** while a person writes, `Disclosure` says `handoff.live` instead of the AI notice, a custom one too, with `data-state="live"` and the privacy link, and turns back when the chat ends. The AI notice is about the bot, which is silent then.
- **Faces:** a person's message has an avatar in the default look: their picture, else initials from their name, else a person icon, on a tint of the accent with the theme's text colour (an accent can be too light for small letters). `avatar: 'none'` hides it with the bot's.
- **Pictures are opt-in twice and gated by `names`:** a channel may send `avatar` (an `https:` URL of at most 512 characters) with a message, from hosts it lists in `avatarOrigins` (`https://host` or `https://*.domain`, checked at startup). Anything else is dropped where the event is checked, so only listed hosts reach the note, the history and the browser. A picture identifies the person as a name does, so a bot without `names` gets none. The embed page adds the origins to `img-src` for such a bot only; the client renders `https:` URLs only, with `referrerpolicy="no-referrer"`, and falls back to initials on error. Slack sends them only with `avatars: true` (default `false`): `profile.image_72` from `*.slack-edge.com`, read in the names' `users.info` call and cache. Gravatar defaults are left out. The trade-off: the visitor's browser fetches the picture from the vendor, which sees their IP address.
- **Texts:** new `handoff.asked`, `handoff.joined`, `handoff.joinedName` and `handoff.endedName`; `handoff.ended` no longer says "I'm back", as the bot speaks in the third person in a line; `handoff.live` now serves the footer. In every built-in language.
- **Public surface (for z1):** `MessageNotices`, `MessageNoticesProps` and `ChatNotice` from `@boldare/askdare/react`; `ChatMessage.notices` and `avatar`; `HistoryMessage.notices` and `avatar`; `LiveEvent.avatar`, `LiveChannel.avatarOrigins` and `MemoryLiveChannelOptions.avatarOrigins` in `testing`; the parts `notice` and `notice-time`, `data-author="person"` on a person's `avatar` and `data-state="live"` on `disclosure`; `slackLiveChannel`'s `avatars`. A 0.8 client drops `notices` and `avatar` with the other unknown fields.
- **Decision 7, the bytes:** the React entry 35,926 → 36,692 B (+766), the headless case 12,688 → 12,975 B (+287), the embed case 13,667 → 13,945 B (+278), the chat app 46,636 → 47,589 B (+953), the chat styles 7,339 → 7,495 B and the skin styles 7,244 → 7,402 B, all gzipped; the loader is unchanged. Every budget holds.

## As built after the security review

Amended on 2026-12-24, after an independent review of 0.9, where the code differs from or adds to the decisions above:
- **The bot's input checks cover live messages (decision 2, amended).** `POST /live` ran neither `onInput` nor moderation, so text the bot would block or redact reached the team's tool and the store as typed, and the model after the chat. It now runs the checks of ADR-0022 as a turn does: `onInput`, then moderation, failing open, under `turnTimeoutMs`. They run after the state, the length and the limits were checked, once a message, and before `send()`. The redacted text is what is sent and stored; a blocked message is neither, and answers `422` with `content_blocked` and a turn's explanation. Since a check may take long, the state is read again after it. A visitor who disconnects meanwhile doesn't stop the message: once the server has it whole, whoever sends it and follows a link expects it to arrive. (The first version dropped it, to avoid a second copy when the chat gave the text back; that lost messages without a word.) So the work doesn't stop with the request and is handed to `waitUntil`, and the chat sends a message with `keepalive`, except one whose request has 10,000 characters or more, since browsers refuse more than 64 KB. The price is a visible duplicate when the connection breaks after the server took the message: the chat gives the text back and the visitor may send it again. A key per message, remembered in the limits store, would remove it; not built. `POST /live` takes the visitor's `locale` for the hook. A bot without input checks makes no extra call or read.
- **The visitor's messages go one at a time (decision 6, amended).** With checks that take varying time, two messages sent at once could reach the person in the wrong order. The chat now sends each after the one before it was answered, delivered or not; showing and typing never wait. A message waits at most 15 seconds for the one before it, counted from when that one went out, so a request that never settles holds nothing back for good; a check that takes longer can still swap two messages. The chat has no mark for a visitor's message on its way, so one that waits looks like a sent one until it comes back. When the page or the chat goes away, what waits goes at once: a message out of order is better than none. A message that comes back stands in the field before what the visitor typed meanwhile, on its own line, and several keep their order: neither text is lost. A new conversation drops what still waits, with the conversation it belongs to. **Each message is pinned to the person and the conversation it was written in,** when it is sent: a retry with a renewed session, a message that waited and a tab whose storage another tab changed all use that conversation's token, or send nothing. (Messages that outlive the page also outlived an identity change, and a retry after a `401` read the next person's token.) A message that wasn't delivered goes back to the field only for its author: not once a signed-in person left or a new conversation began. The server gives no order of its own. Several instances would need a queue or a lock per conversation in the shared store, held through a check of up to `turnTimeoutMs`, and two requests that arrive swapped would still be swapped; one message at a time gives every client the same for nothing, and the protocol docs ask for it.
- **The visitor's words are a quote in Slack (decision 8, amended).** They were posted as bare text by the same bot as the add-on's own sentences, so a visitor who typed the closing sentence produced an identical message. Each is now a `rich_text` block: the label "Visitor" over a `rich_text_quote`, whose bar Slack draws beside every line. The top-level `text`, which notifications and screen readers use, is "Visitor: " and the message on one line, escaped as before. The add-on's own posts stay plain sentences that never start with "Visitor", and the instructions tell the team that every post that does is the visitor's, to its end. (They first said that anything outside a quote is askdare's, which the labelled line below broke.) A prefix alone was rejected: a line break and the same prefix imitate it. Another `username` or icon needs the scope `chat:write.customize`. Checked in Slack's docs on 2026-12-24 ([rich text quote](https://docs.slack.dev/reference/block-kit/block-elements/rich-text-quote-element), [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage)): blocks need no scope beyond `chat:write`; mentions and links are elements of their own, but the docs neither say outright that a text element is literal nor give a size limit. So a typed `<!`, `<@` or `<#` is split over two elements, and a message whose blocks Slack refuses goes as the labelled line alone. Not yet seen in a real workspace.
- **Untrusted lines are marked in every plain-text report** (decision 9's transports, the Slack request, and `emailHandoff` of ADR-0030). The visitor's text stood unindented under labels such as `Bot:`, so a message could fake the bot's answer or a "Signed-in user:" block. Every line of the summary, of a message and of a field with more than one line now starts with `>`, for LF, CR, vertical tab, form feed, U+0085, U+2028 and U+2029. `>` reads as a quote in mail and in Zendesk's Markdown, and costs two characters a line of each report's limit. The contact details' heading says the visitor typed them and nobody verified them, unless they are only the signed-in user's address.
- **A read's cost is bounded (decision 4, amended).** With an `after` cursor it couldn't find, a read went back through every copy of the state note, up to 1,000 items a poll. It now stops 250 items past the newest state note, or past the bot's items when the bot answered after the chat; the rest of a page already read is used. That is room for the 100 replies one answer holds, with their notes, so a tab that was hidden gets up to 100 missed replies, in order and once, also when the chat ended, the bot answered or a second chat began meanwhile. Older ones show after a reload. (The first version counted state notes instead, and took `ended` for one: a chat of 60 replies read and 50 unread lost 26 of them when it ended. A tab hidden through a second chat, or through a turn of the bot, lost all of the first chat's.) Reads also have a limit per IP and bot, 600 a minute after the 60 per visitor: 30 visible chats at the fastest pace of 20 a minute, or 150 quiet ones, behind one address. It is fixed, like the limit per visitor.
- **Live messages count in the next turn's reservation (decision 2, amended).** A turn reserves the conversation's size as the last turn settled it, so what a live chat wrote, up to about 200,000 tokens, was reserved as nothing. Each stored message, the visitor's or the person's, with its note, now adds its characters divided by 2, the estimate for a turn's own text, in one atomic hit of the limits store. It charges no budget. The next turn's settlement replaces the sum with real usage. Since only a turn can correct it, a sum above a daily budget would refuse every turn for as long as it is remembered, up to 30 days: 100 messages of 4,000 characters reach the default `dailyTokensPerIp`. So the history, whatever its source, brings a turn's reservation to three quarters of each daily budget at most, by that budget's own size: capping all of them by the smallest let many addresses together pass the bot's budget. Not the whole, since others behind the same address or on the same bot may have used some of a fresh day; not half, which would let two such turns run at once. One fits a budget at a time, and once it settles its real size is charged, so the free reading this item closed stays closed. A count that fails is reported and doesn't fail the message, which is already sent and stored.
- **The kill switch covers the inbound route (decision 5, amended).** With `ASKDARE_DISABLED=true`, signed events were still written to conversations. The route now answers `503` before it reads the body. The switch is documented as switching off every bot, and it is what an operator reaches for when a signing secret leaks. `503` rather than `200`: Slack [sends the event again](https://docs.slack.dev/apis/events-api/) at once, after 1 minute and after 5, so a short switch-off loses nothing, while a `200` would lose every reply. The price: a longer one loses replies without a word to the person who wrote them. Slack turns an app's events off when more than 95% of its deliveries fail within 60 minutes, but not on its own for an app with under 1,000 events an hour (checked on 2026-12-24).

## The API review of 0.9

Amended on 2026-12-24, before the first publish: `slackHandoff` is now **`slackLiveChannel`**, and `SlackHandoffOptions` is `SlackLiveChannelOptions`. The function returns a `LiveChannel` for `liveChannel`, while `hubspotHandoff`, `zendeskHandoff`, `webhookHandoff` and `emailHandoff` return a function for `onHandoff`, so the old name pointed to the wrong option. The new one matches `memoryLiveChannel`. This ADR uses the new name throughout. `@boldare/askdare-hubspot` also exports `HubSpotLegalBasis`, the type of its `legalBasis` option.

## As built in 0.10-l1: live chat only while chosen people are available

Amended on 2026-12-25, by task l1. It adds to decision 8 and changes no other decision.

- **What it does:** `slackAvailability({ token, people, doNotDisturb?, whenUnknown?, cacheSeconds? })` from `@boldare/askdare-slack` returns a function for a bot's `handoff.available` (ADR-0030, decision 3). It counts the bot as available while one of the chosen people is active in Slack. Otherwise core does what it does when nobody is available: the form as a message to leave, or `unavailable`. One-way requests take the same path.
- **Options and defaults:** `people` is 1 to 20 member IDs, or a function of the bot's ID that returns them, checked on each check. `doNotDisturb` is `'ignore'` (default) or `'unavailable'`. `whenUnknown` is `'unavailable'` (default) or `'available'`, the answer when nobody is known to be active and a call failed or ran out of time. `cacheSeconds` is 10 to 600, default 60. A wrong option throws a `TypeError` that names it and quotes no value.
- **Methods, scopes and tiers:** `users.getPresence` per person (`users:read`, Tier 3), and with `doNotDisturb: 'unavailable'` also `dnd.info` per person (`dnd:read`, Tier 3), all at once. The answer is `true` as soon as one person counts, without waiting for the others.
- **Why `dnd.info` and not `dnd.teamInfo`:** `dnd.teamInfo` takes up to 50 people in one call, but it is Tier 2, and one batch would have to be shared across people and checks. With at most 20 people and a cache, one Tier 3 call per person is simpler and fits the limits.
- **The budget:** a check settles within 1.5 seconds of starting, inside ADR-0030's two, since core passes the hook no `AbortSignal`. A call gets no retry, so a `429` is a failure. A call that lands after its check answered still fills the cache.
- **The cache,** per `slackAvailability()` instance: by method and person, for `cacheSeconds` from the answer, at most about 1,000 entries, with one call in flight per method and person. A failure isn't kept. Bots that share an instance share it, and every server instance has its own.
- **Warnings:** a refusal for good, such as `missing_scope`, `user_not_found` or `invalid_auth`, is logged once per Slack error code and instance with the method, the code and a hint, never the token, a person's or a bot's ID. Transient failures and malformed answers aren't logged.
- **Do Not Disturb by schedule only:** a bot token sees a person's notification schedule but not a pause they set by hand, since Slack sends the `snooze_*` fields only for the token's own user. Slack doesn't document which form an ongoing window takes, so both count.
- **Mobile activity:** Slack marks a person away after 10 minutes without activity. Its docs don't say whether the phone app counts as activity.
- **What doesn't change:** core, its two seconds and its single call site, and decision 13, which keeps business hours out. This builds on `available()` and adds none.
- **Public surface (for the release's API review):** `slackAvailability` and `SlackAvailabilityOptions` from `@boldare/askdare-slack`.
- **Not yet run against Slack:** the Slack facts come from Slack's method pages as found on 2026-12-25 and `@slack/web-api` 8.10.0's types. The live check in `docs/live-testing.md` is left to the maintainer.

## As built in 0.10-l2: the whole conversation when a live chat starts

Amended on 2026-12-26, by task l2. It adds to decisions 5 and 8 and changes no other decision. A bot without the setting behaves as in 0.9.

- **The setting:** `handoff.live.wholeConversation` is `false` by default. `true` and `{}` mean `{ maxMessages: 200, maxCharacters: 100_000 }`. `maxMessages` is a whole number from 1 to 1,000, and `maxCharacters` one from 4,000 to 400,000. A wrong value throws a `TypeError` that names the option. The setting never widens ADR-0030 decision 4's content levels: with `handoff.content` other than `'transcript'`, the default `'none'` included, the bot is refused at startup. A bot with the setting and a live channel without `earlier()` is refused by the handler, naming the bot, the setting and the channel.
- **The port (decision 5):** `LiveChannel` gains an optional `earlier(target, conversation, signal)`. `conversation` holds the report `open()` got, the `messages` (`{ role, author?, text }`, oldest first, ending with the report's transcript), `omitted` (`{ messages, exact }`) and `active()`. askdare calls it once, in the background, after the `waiting` note, for the model's call, the button and the form alike. The method's doc comment gives adapters the rules: post only what the request didn't show, escape and mark every text as `send` must, never start a post with what the visitor could have typed, ask `active()` before each post and stop quietly when it is false, and say once that messages are missing when a post fails, `active()` throws or the signal aborts, then throw. The port's other methods keep their 10 seconds. `memoryLiveChannel()` records the call. ADR-0055 decision 1 keeps the name `LiveChannel.post` for the console's replies.
- **The join:** the open reads the latest history page once, as before, and keeps what it read: the capped messages with their authors, the page's older messages and its `next` position. The report's `transcript` stays `{ role, text }` with the same caps, so no author reaches `onHandoff`, a webhook or an e-mail. The earlier messages are collected from those, then from older pages, so `messages` always ends with the report's transcript, or with its newest messages when the limits cut inside it. A message stored after the open, such as the visitor's first live message, isn't among them. The text is what `POST /history` shows after the output checks, with no notes, tool calls or form values, and a person's message keeps `author: 'person'`.
- **How limits count:** newest first, from the newest message the request carries. Characters are UTF-16 code units over the messages' text. At the first message that would pass either limit, that message and every older one are left out, as the report's own cap does. The reading goes on only to count them.
- **The read cap:** at most 50 history pages in all, the open's read included, about 5,000 stored items. `exact` is true only when the reading reached the conversation's first page. A failed read of an older page stops the reading: what was collected is posted with `exact: false`, and `onError` hears the error's class name. The deadline stops the reading too, but then nothing is posted (next item).
- **The deadline:** 150 seconds from the start of the background work, reading included. The signal aborts then, and askdare waits 10 seconds more for an adapter that ignores it. When the deadline passes during the reading, the channel isn't called, so the thread gets no line about it, and `onError` hears the timeout. The arithmetic of the upper ends: at 4,000 characters a post, 400,000 characters are about 105 posts, so about 105 seconds at one post a second, which leaves time to read. A chat the model opens starts posting after its turn, by 120 seconds with the default `turnTimeoutMs`, so it ends by 120 + 150 + 10 = 280 seconds, within the route's documented `maxDuration` of 300. The docs ask for a `maxDuration` of at least `turnTimeoutMs` plus 160 seconds. Escaping and `429`s can still need more time: then the deadline stops the posting and the thread says that messages are missing.
- **`active()`** only reads. It is false when the store has no conversation, or one of another bot. Otherwise it reads the state without the timeouts' notes, and is true only while the newest state note has this target and is `waiting` or `live`. A scan that can't reach a state note counts as false, and a failed read throws. It never appends and never tells the channel, so a `waiting` chat past `waitMinutes` gets no `missed` note from it. The posting holds no conversation lock and changes neither the state, the `waiting` note, the response nor the visitor's `POST /live`.
- **The Slack posts (decision 8, with h3's amendment and the security review's):** every post goes to the request's thread with the `PLAIN` fields, and the add-on remembers it, so a ✅ on it ends the chat without a lookup. The thread gets the messages the request didn't show: the request's share is counted with the same fitting loop as the request, and a message the request shows is never counted as left out. Each post opens with the add-on's own line, "Earlier in this conversation (n of m):", and the first says how many older messages were left out ("12 earlier messages were left out.", "More than 12 …" when the count isn't exact, or "Earlier messages were left out."). Each message is a blank line, its label (`Visitor:`, `Team:` for a person's, `Bot:` otherwise) and its lines quoted with `>`, as in the request. A message that doesn't fit goes on in the next post under its label with "(continued)", and a line longer than a post is cut between characters, each piece marked. Each post is escaped and holds at most 4,000 characters. Posts start at least a second apart, the first included, counted from the call: for the button and the form, the request and the instructions went out before it, and askdare may have read older pages in between. A `429` gets one retry after `Retry-After`. When a post fails, `active()` throws or the signal aborts, the add-on posts "Earlier messages are missing here: the rest couldn't be posted." once, with no retry, and throws the original error.
- **Why `INSTRUCTIONS` stays:** its sentence that every post starting with "Visitor" is the visitor's still holds, since no earlier post starts that way, and the request already quotes the visitor's words the same way. Changing it would change every live chat's thread, and a bot without the setting must see none.
- **Privacy:** more personal data goes to the live channel: the earlier messages, the visitor's, the bot's and the team's from earlier chats. In Slack it stays under the workspace's retention, and deleting the conversation in askdare doesn't delete it there. `docs/privacy.md` and `THREAT_MODEL.md` T48 say so. Nothing of the messages, a target or an ID reaches a log or `onError`.
- **Left out:** the request still labels a person's earlier messages "Bot", as `ChatHandoffMessage` has no author. `askdare doctor` has no line about the setting, and its `maxDuration` check doesn't add the 160 seconds. Both are follow-ups.
- **Public surface (for the release's API review):** `handoff.live.wholeConversation` and `LiveWholeConversation` from `@boldare/askdare`. `LiveChannel.earlier`, `LiveEarlierConversation` and `LiveEarlierMessage` from `@boldare/askdare/next`. The `earlier` record in `MemoryLiveCall` and `failNext('earlier')` from `@boldare/askdare/testing`. `slackLiveChannel` implements `earlier`. Its posts' wording is not API.

## Consequences

- **New public API (ADR-0006, listed by z1):**
  - `handoff.live` in `defineBot`;
  - `liveChannel` in `createChatHandler`;
  - `LiveChannel`, `LiveEvent`, `LiveEndReason`;
  - `memoryLiveChannel` in `testing`;
  - the four states;
  - `author` and `name` on history messages;
  - `POST /live`;
  - the new error code;
  - `from` on `message.received`;
  - the `MessageAuthor` primitive and its `author` part;
  - five texts;
  - three add-on packages.

  All are additive: minor changesets.
- **The first inbound endpoint.** Until now every request came from the visitor's browser. The Slack route is called by Slack and authenticated only by its signature. `/security-review` runs on h1 and h3.
- **Polling costs requests:** about 20 a minute per visitor while a person is asked or writing and the page is visible, each one store read. On OpenAI Conversations, those count against the project's request rate limit.
- **A person's reply can take up to 15 seconds to show** after a quiet minute.
- **A live chat's messages stay in the conversation,** so later model calls read them, at input cost.
- **Slack keeps what the visitor wrote** under the workspace's retention, and workspace members can read the request message's encrypted metadata.
- **Zendesk needs OAuth from day one,** since its API tokens end on 2027-04-30. **HubSpot needs a service key** for new setups.
- **The React budget's room goes to live chat,** after b1 frees it. The next feature that grows the chat makes room again (ADR-0028).

## Alternatives considered

- **A held SSE stream for replies,** within `maxDuration`, reconnecting. Push latency is better, but without pub/sub the server still reads the store in a loop, inside a function billed by duration. It needs reconnect and resume logic in the chat, which costs more bytes than a timer, and buffering proxies break it. Long-polling is the step to take if 3 seconds proves too slow.
- **Pub/sub through Upstash or Postgres `LISTEN`.** It would make live chat need a shared store beyond the conversation store, and wouldn't remove the reconnect problem on serverless hosts.
- **A lazy live chat chunk.** Measured larger on first load in every case (see "What the prototype measured").
- **A budget raise instead of b1.** ADR-0028 decision 3 asks for room first, and 0.8-b1 showed 300 to 500 B can be found with the same behavior.
- **`stopBot: false`,** where the bot keeps answering while a person is asked or writing. That makes two voices answering the same messages. The visitor who wants the bot back starts a new conversation, or waits for `missed`.
- **A person's message as a `developer` note or a `user` message.** A note gives the person's text developer authority, and that text can quote anything. A `user` message puts it in the visitor's voice.
- **A new stored item kind for a person** (`role: 'person'`). It changes the `ConversationStore` port and every store's schema, and OpenAI's items have no such role.
- **A mapping store (thread to conversation) instead of a sealed reference.** It needs storage askdare doesn't have, and the OpenAI store can't index by thread.
- **Slack: a slash command or a keyword to end.** Slash commands don't run in threads, and a keyword is typed by accident.
- **Slack: `conversations.replies` polling.** It is rate-limited for non-Marketplace distributed apps, and events are cheaper anyway.
- **One `@boldare/askdare-handoff` package with subpaths.** Its version would move for every vendor's change, and its dependencies would grow for all of them.
- **Plain text for a person's messages.** It is safe, but needs a second rendering branch (bytes) and loses links. The Markdown sanitizer already handles untrusted text.
- **Zendesk API tokens** (the brief's plan). They end on 2027-04-30, and new accounts can't create them at all.

## Settled with the maintainer (2026-12-04)

Accepted with every recommendation under "Open questions". So:
1. Replies reach the chat by polling `POST /live`.
2. The bot is silent from `waiting` until the chat ends; there is no `stopBot` option.
3. Four states, `missed` included, with `waitMinutes: 10` and `idleMinutes: 30` by default.
4. A person's messages are `assistant` items after an `[askdare:live]` note, rendered as sanitized Markdown.
5. b1 frees at least 350 B in the React entry and 200 B in the headless case; no lazy chunk; a raise only by its own ADR.
6. `message.received` gains `from: 'person'`, with the 5 B change to the loader's allowlist in h2.
7. Slack ends a chat with a ✅ reaction; people's names are off by default.
8. Zendesk uses OAuth client credentials, and HubSpot a service key.
9. One package per vendor.
10. The console shows the live state in the review; dashboard counts are unchanged.

The maintainer also asked whether HubSpot and Zendesk can be tested for free. They can:
- HubSpot with a free developer test account;
- Zendesk with its 14-day trial, opened just before h5's smoke test.

## Open questions (settled above)

Each had a recommendation, and the maintainer accepted them all.
1. **Replies by polling `POST /live`** (decision 4). Recommended: polling every 3 s, backing off to 15 s, while visible. Alternative: a held SSE stream.
2. **The bot is silent from `waiting` until `ended` or `missed`, with no `stopBot` option** (decision 2). Recommended: yes. Alternative: `stopBot` as the brief sketched, with the bot answering while waiting.
3. **Four states, `missed` included** (decision 1), with defaults `waitMinutes: 10` and `idleMinutes: 30`. Recommended: yes. Alternative: three states, with `ended` covering "nobody joined".
4. **A person's messages are `assistant` items after an `[askdare:live]` note, rendered as sanitized Markdown** (decisions 3 and 7). Recommended: yes.
5. **The budget:** b1 frees ≥350 B in the entry and ≥200 B headless; no lazy chunk; a raise only by its own ADR if b1 fails (decision 7). Recommended: yes.
6. **`from: 'person'` on `message.received`,** with the 5 B loader allowlist change in h2 after r1c (decision 7). Recommended: yes. Alternative: no field, so the page can't tell a person's reply from the bot's answer.
7. **Slack: ending with a ✅ reaction on the request message,** and people's names off by default (decision 8). Recommended: yes.
8. **Zendesk with OAuth client credentials, HubSpot with a service key** (decision 9), against the briefs' API token and private app. Recommended: yes, forced by the vendors' sunsets.
9. **One package per vendor** (decision 10). Recommended: yes.
10. **The console** shows the live state in the review; dashboard counts unchanged (decision 11). Recommended: yes.
