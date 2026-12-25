# ADR-0047: Claude directly from Anthropic, a provider and key per bot, and where conversation state lives

- **Status:** Accepted on 2026-12-24 by the maintainer, with every recommendation (see [Settled with the maintainer](#settled-with-the-maintainer-2026-12-24)). Decisions 3, 4 and 9 were amended on 2026-12-25 with the results of the spike (see [Amended after the spike](#amended-after-the-spike-2026-12-25)). What this ADR takes from ADR-0042 is listed below (see [What depends on ADR-0042](#what-depends-on-adr-0042)); its code ships in 0.9.
- **Date:** 2026-12-24
- **Extends:** [ADR-0024](0024-conversation-store.md) (native content in stored items), [ADR-0026](0026-provider-path.md) (its conditions for a native adapter) and [ADR-0042](0042-provider-profiles.md), decision 1 (one provider per handler). Their texts stay as they are.
- **Amends:** ADR-0026, decision 5, in five points: the public port is one model call, not `ModelGateway` (decision 1); a bot's instructions go in `system` even when they change between turns (decision 3); knowledge keeps askdare's own citation markers instead of `search_result` blocks; server-side fallback after a refusal is opt-in (both decision 4); and voice and moderation may come from another provider (decision 6).
- **Related:** [ADR-0002](0002-openai-only-no-leaked-types.md), [ADR-0004](0004-threat-model.md), [ADR-0006](0006-support-matrix-and-versioning.md), [ADR-0015](0015-reply-options.md), [ADR-0025](0025-knowledge-index.md), [ADR-0029](0029-compaction-for-item-stores.md), [ADR-0036](0036-model-settings.md), [ADR-0037](0037-file-store.md), [ADR-0039](0039-prompt-versions.md).
- **Evidence:** spike S6a ([findings](../../spikes/s6-claude/FINDINGS.md), 2026-11-23, on `claude-opus-5-5`), ADR-0042's code, and Anthropic's and helping.io's public pages, read on 2026-12-24 (see [Sources](#sources)). The ADR was written without a request to any API; spike S15 ([findings](../../spikes/s15-claude-native/FINDINGS.md), 2026-12-25, on Haiku 5.5, Sonnet 5.6 and Opus 5.6) then tested decisions 3 and 4 live.

## Context

0.10 has to let a bot run on Claude under the site's own contract with Anthropic, and let two bots of one handler use different providers and keys. Three facts shape how:

- **The turn loop lives in `src/openai/turn.ts`.** It holds more than OpenAI's wire format: approvals, handoff, forms, budgets, search counters and the order of appends that never stores a call without its output. `ModelGateway.runTurn` hides all of it behind one method.
- **One handler has one gateway**, and `gateway()` takes no bot.
- **Newer Claude models check that a conversation is append-only.** S6a didn't meet this, because it ran on Opus 5.5 without changing anything earlier in a conversation. OpenAI has a similar rule from GPT-6.2 on, but drops the reasoning concerned instead of failing.

### What Anthropic's docs say today (2026-12-24)

| Topic | Fact | What it means here |
| --- | --- | --- |
| State | The Messages API is stateless: each request carries the conversation. Beta message threads keep one in memory for at most an hour after its last use, can't be read or deleted, and aren't eligible for zero data retention (ZDR) | An item store of your own is required |
| **Prefix check** | A replayed thinking block is valid only if `system`, `tools` and every earlier message are what they were when Claude wrote it. If not: a 400 on Opus 5.6, Sonnet 5.6 and Fable 5.2, and a *possible* 400 on Opus 5.5, Sonnet 5.5 and Haiku 5.5 | Decision 3 |
| Leaving thinking out | Allowed for the oldest blocks, the newest, or all of them, never for one in between, and **not for the current turn while a tool call is open**. It costs reasoning and part of the cache | The way out when something did change |
| Another model or account | Blocks the new model can't read are dropped without an error or a charge. Blocks from Fable and Mythos 5.2, Opus 5.6, Sonnet 5.5 and 5.6 and Haiku 5.5 work only in the account that made them | Changing a bot's model or key is safe |
| `role: "system"` messages | No beta header on Opus 4.8 and later, Sonnet 5.5 and later, Haiku 5.5, Fable and Mythos. Sonnet 5, Haiku 4.5 and older models refuse them. One must directly follow a `user` turn, and precede an `assistant` turn or end the list. Not for text other people can write. Sonnet 5.5 and Haiku 5.5 may ignore some of them right after tool results | askdare's notes need a new place (decision 3) |
| Streaming | `message_start`, content blocks (start, deltas, stop), `message_delta` with cumulative usage, `message_stop`, plus `ping` and `error`. New event types may appear | Every protocol event has a source (S6a) |
| Tools | `tool_choice` `any` or `tool` answers 400 on Opus, Sonnet, Fable and Mythos from 5.5 or 5.1 on. Tools may run only when `stop_reason` is `tool_use`. Changing `tool_choice` drops the cached messages, say the docs; S6a saw them survive | askdare forces no tool; the last step uses `none` |
| Caching | Top-level `cache_control` moves the breakpoint by itself. Writes cost 1.25× input (5 minutes). Reads cost 0.1×, 0.05× on Opus and Sonnet 5.5 and 5.6, or 0.025× on Fable 5.1 and 5.2 | On by default; the dashboard needs a price for writes |
| Usage | `input_tokens` leaves out cached and written tokens. The API reference lists no charged amount | Mapped as in S6a; no `costUsd` |
| Errors | `error.type` and a code. A spend cap is a 429 with the code `enforced_spend_limit_reached` and no `retry-after`; a spend limit you set yourself is a 400. 529 means overloaded | The classifier reads the code first |
| Refusals | HTTP 200 with `stop_reason: "refusal"`, possibly after some text or a tool call. **While a declined turn stays in the history, later requests to the same model keep being refused.** Retrying on another model inside the request is beta, and Haiku 5.5 has none | The turn is left out afterwards (decision 4) |
| Files | The Files API isn't ZDR-eligible, and files are visible to the whole workspace. The request limit is 128 MB, and 600 PDF pages (100 below a 1M window) | Files go inline from the app's file store |
| Token counting | A separate endpoint that returns an estimate | Not used: budgets work from `usage` |
| **Retention** | Prompts and answers aren't kept by default. "Covered Models" (Fable, Mythos and **Opus 5.6**) need 30 days, unless the organisation qualifies for them with ZDR; others get an error. Content flagged by safety systems may be kept for up to 2 years, ZDR included | The docs must say it per model |
| **Region** | Inference runs `global` (the default) or `us`. Data at rest: `us` only | **No EU option when calling Anthropic directly** |
| Not offered | Embeddings. No moderation or transcription endpoint in the pages read | Decision 6 |
| SDK | `@anthropic-ai/sdk` 1.25.0, Apache-2.0, Node.js 20+. Retries twice, as askdare's OpenAI client does. Reads its key, address, extra headers, log level and tracing mode from environment variables. Two of those can put conversations in logs or traces | The adapter sets each one itself (decision 7) |
| DPA | Public, and part of the commercial terms | Meets ADR-0042's criterion 2, with the public list of sub-processors |

## Decision

What an app writes for Claude on every bot:

```ts
import { anthropic } from '@boldare/askdare-anthropic';
import { createChatHandler } from '@boldare/askdare/next';

export const { GET, POST, DELETE } = createChatHandler({
  bots: [support],
  conversations: postgresConversations(),
  provider: anthropic(), // ANTHROPIC_API_KEY, read on the first request
  // Knowledge needs an index of your own, and attachments a file store.
});
```

And for a provider and key per bot:

```ts
const docs = openai();
const customers = new Map<string, ModelProvider>(); // one handle per key

provider: async ({ botId }) => {
  if (botId === 'docs') return docs;
  const apiKey = await keyFor(botId); // the app's own lookup; throws when there is none
  const known = customers.get(apiKey) ?? anthropic({ apiKey });
  customers.set(apiKey, known);
  return known;
},
```

### 1. The public port is one model call; the turn loop moves to core

**Recommended:** the loop moves from `src/openai/turn.ts` into provider-neutral code, and an adapter implements a small port, `ModelAdapter`:

```ts
interface ModelAdapter {
  /** Marks native items and reports: 'anthropic'. */
  readonly id: string;
  /** Changes when what it sends changes; part of the eval fingerprint. */
  readonly version: string;
  /** For messages to the developer: 'Anthropic'. */
  readonly label: string;
  readonly capabilities: ModelCapabilities;
  /** One model call. Ends with exactly one `done`, or throws. */
  respond(call: ModelCall): AsyncIterable<ModelEvent>;
  /** What an error means: configuration, too_long, blocked or temporary (ADR-0042, decision 5). */
  classify(error: unknown): ModelFailure;
  /** Free or nearly free checks for `askdare doctor`. */
  diagnose(request: AdapterDiagnoseRequest): Promise<readonly DoctorCheck[]>;
}
```

- **In (`ModelCall`):** the model ID and settings, instructions, a note for this call only (such as "tools are unavailable now"), the stored items to replay with files already read into bytes, tools as JSON Schema, `toolChoice: 'auto' | 'none'`, an optional output schema (the eval grader), the output limit, a pseudonym for the end user, and the abort signal.
- **Out (`ModelEvent`):** text and reasoning summary deltas; the start of a call; and `done`, with the items to store, why it stopped, the usage, the model that answered and an optional charged cost.
- **Stays in core, for every provider:** budgets and reservations, Zod checks of arguments, approvals, handoff, forms, reply options, guardrails, append order and conflicts, citations, protocol events, and eval's observer and fingerprint (from the neutral call and the adapter's `id` and `version`). **This is the reason for the recommendation:** security-relevant code exists once, and an adapter can't forget it.
- **Stays internal:** `ModelGateway`, OpenAI's Conversations mode, vector stores, uploads to OpenAI Files, transcription, moderation, and ADR-0042's `openResponses()`.
- **Two layers, one loop.** Core's loop calls an internal port that is wider than the public one, because OpenAI's path needs more: `allowed_tools`, a limit on hosted tool calls, conversations kept at OpenAI, searches counted during the stream, and recovery from expired files and unanswered calls. A `ModelAdapter` is wrapped into that internal port once, in core. Where a tool isn't offered on a step, the adapter still sends it, so the cache holds, and core answers a call to it with a fixed "not available" result.
- **The API review ADR-0026 asked for:** none of its OpenAI-named fields reach the port. `safetyIdentifier` becomes `endUser`; `vectorStoreId` and `file_search` stay behind; `answerItemId` is core's own.
- **An adapter package** has `@boldare/askdare` as a peer dependency and its vendor's SDK as its own dependency. It passes the adapter to a new public function, `modelProvider(adapter)`, which returns ADR-0042's opaque `ModelProvider`. It imports nothing from `openai`, and its published types name neither SDK: `check-dts-no-leak.mjs` runs on it with `@anthropic-ai/sdk` added to its list.
- **A contract suite** in `@boldare/askdare/testing` runs any adapter through text, parallel calls, a stream that breaks off, every stop reason, usage and replay.
- **The port is marked experimental until 1.0:** one adapter outside core isn't enough to freeze it. A breaking change to it before then is a minor release with a changeset, as ADR-0006 allows for 0.x.

### 2. Items stay neutral, with the provider's own content beside them

**Recommended:** ADR-0024's items stay the record. Beside them, a `native` item holds Claude's assistant content exactly as returned, and a new optional field says which items it repeats:

```ts
{ id, type: 'native', provider: 'anthropic', family: '<model ID>', covers: ['itm_1', 'itm_2'], data }
```

- **To the same provider**, core hands the adapter everything, and the adapter sends `data` in place of the covered items. **To any other provider**, core drops native items, as today, and the neutral ones carry the text, calls and results. So a switch in the middle of a conversation keeps what was said and done and loses only the reasoning.
- **Within Claude**, the adapter replays native content to another model too: the API drops what that model can't read.
- **History, paging, the console and deletion** read neutral items, so they need no change. The native copy goes with its conversation.
- **Cost:** answers are stored twice. In S6a, 20 turns came to 79 KB as Claude's transcript.
- **No migration:** the Postgres store keeps each item as `jsonb`. A 0.9 server that reads a 0.10 conversation ignores native items of a provider it doesn't know, so rolling back is safe.
- **A native item and the items it covers are appended together**, or a crash could leave one without the other.

**Compaction (ADR-0029):** `limits.compactAt` is refused at startup on Claude in the first version. Anthropic's on-demand compaction (beta) fits ADR-0029's design, since it runs after the turn, keeps recent turns and returns a block to store. It can come later as an optional `compact` on the port. Until then `limits.maxTurns` bounds a conversation. ADR-0029's open question, a fallback for providers with no compaction at all, stays open.

### 3. Claude's prefix check: send thinking only where it is still valid

askdare changes what comes before a thinking block in these places:

| What changes | When |
| --- | --- |
| `system` | Instructions are a function of the visitor's context, evaluated again **on every step**; a deploy edits them; `LAST_STEP_RULE` is appended on the forced last step |
| `tools` | A tool's `load`, an MCP server's list, a deploy |
| Earlier messages | A file replaced by its placeholder once it is gone |
| Notes | Handoff and form notes can land in the middle of a turn, and `developer` notes follow an answer, where Claude refuses a `system` message |

**Recommended,** in this order:

1. **Nothing changes inside a turn.** Instructions and tools are read once per turn. This matters most: during a tool loop the current turn's thinking has to go back, so there is no way out if its prefix changes.
2. **Between turns, a hash decides.** With each native item the adapter stores a hash of what came before it as sent (`system`, `tools` sorted by name, messages and the previous thinking block), over canonical JSON, because `jsonb` doesn't keep the order of keys. An older thinking block that is left out doesn't make a later one invalid. The adapter replays thinking only where the hash still matches. A change therefore drops the thinking written before it and keeps what is written after. This needs no beta header and leaves no gap. Switching to another Claude model and back needs no rule of its own.
3. **Every note goes in one place:** after the **last** of the visitor's messages before the next answer, as `role: "system"` messages, several notes together in their stored order. A visitor can send several messages in a row, and Claude answers 400 to a `system` message with a `user` message after it. So none lands inside a turn, or between a call and its result.
4. **Notes get a wording for that place.** Today's say "the *next* assistant message was written by a person" or "replaced your previous answer with the message that follows". Moved, they would describe Claude's own coming answer. Core gives such notes a fixed text that points back, and starts each with a fixed line such as "This app received the following while the visitor was writing.": without it, Haiku acted on the note in 3 of 9 tries, with it in 9 of 9. An answer that was withheld or replaced is left out of Claude's requests, and only the replacement is sent.
5. **The last step's rule** is a note for that call, after the tool results, not part of `system`. **It is required:** when another tool was still needed, no model gave a usable answer without it (0 of 15; Sonnet and Opus returned an empty one), and all did with it (15 of 15). Later requests don't contain it, so the hash drops that step's own thinking. The lower output limit S6a advised for this step stays.
6. **A 400 from the check anyway** is retried once without the thinking of earlier turns, and a stored marker keeps that thinking out from then on. It is logged without content.

- **Only askdare's fixed texts** go in `role: "system"` messages. The page's context stays in the user message (ADR-0013), tool results stay tool results, and a name a person typed, such as a team member's in a live chat, stays out.
- **Instructions that change every turn** (a clock, for example) work, but cost the earlier reasoning and the cache each time. ADR-0026 wanted per-request context out of `system`, but a function returns one text, and the library can't tell which part of it changed. Outside production the adapter warns once per bot, and the docs show a tool as the place for changing facts.
- **Models that refuse `role: "system"` messages** aren't supported by the adapter. `doctor`'s request contains one, so it finds out before a visitor does.
- Anthropic's own setting (`prefix_mismatch_behavior: "drop_block"`) is a beta, and its docs advise against sending it on every conversation. The hash left out exactly what it drops, in 28 of 28 comparisons, so askdare doesn't send it.
- OpenAI's path keeps its behavior in 0.10. Whether rules 1 and 5 would help GPT-6.2 and later there too is a question for a task of its own.

### 4. The Claude adapter

| Topic | Behavior |
| --- | --- |
| Reply options | `suggest_replies` before the answer (ADR-0026, decision 6): never after it, where Sonnet and Opus lost 7 of 10 answers. On Sonnet and Opus it is one more call, about 1 s, on turns that offer options; Haiku writes the options in the same response as the answer. `anthropic({ models: { [id]: { replies: 'off' } } })` turns it off. The library names no model |
| Knowledge | Your own index only, with the results and `[k…]` citation markers every other model gets today. They live in the stored text, so sources survive a reload and a change of provider. Claude's `search_result` blocks cite equally well, but cost 1.7 to 1.9 times as much per answer and would need another prompt rule, passages in the port and a translation back into markers. `knowledge.vectorStoreId` is refused at startup |
| Attachments | Images and PDFs inline, from a file store (`files`). Without one, `attachments` is refused at startup |
| Caching | On, with the 5-minute lifetime |
| Settings | `model.reasoning.effort` maps to `output_config.effort`; a value Claude lacks and `model.verbosity` are refused at startup. The docs advise setting it: `medium` is the default on some models and `high` on others |
| Output limit | 4,096 tokens by default, thinking included, since Haiku cut off one answer at 1,024. The forced last step keeps 1,024. A bot's own limit wins |
| Cut-off or empty answers | An answer cut off inside a tool call is stored without that call, or Claude refuses the next request. An empty answer with `end_turn` is an error (`upstream_error`), never shown as an empty message |
| End user | `metadata.user_id` gets the same HMAC pseudonym OpenAI gets today, never an ID or an e-mail |
| Refusals | The visitor sees the usual text for `content_filter`, any partial answer is withdrawn, and **no call of that response runs**. A stored note keeps the declined turn (message, calls, results and partial answer) out of every later request, like ADR-0042's blocked message, or the conversation would be refused from then on. If a tool had already acted, the note says so. History still shows the turn |
| Retry after a refusal | `models: { [id]: { refusalFallback: true } }` lets Anthropic retry on the model it recommends (beta). Off by default: it isn't available for every model, and another model then answers |
| Grader | Structured outputs, if the model's entry says so, as in ADR-0042 |
| Errors | 401, 402, 403 and 404, an unknown model, a refused parameter, a retention mismatch, both kinds of spend limit and an account without credits (a 400 `invalid_request_error` that says the credit balance is too low, not a 402): `bot_unavailable`. `model_context_window_exceeded` or a prompt that is too long: `error.conversationTooLong`. Other 429s, 5xx and 529: `upstream_error`, with `Retry-After` |
| Refused at startup | `moderation` and voice (unless decision 6 supplies them), `webSearch`, `openaiConversations()`, `limits.compactAt`, `eval.serviceTier` |
| `doctor` | The key and each bot's model through the free models endpoint, then one free token count per bot with a `system` message in it. The second request finds an account without credits, which the models endpoint doesn't, and a model that refuses such messages. A warning when the bot's instructions change between two calls |

**Only `api.anthropic.com` in 0.10.** Claude on Amazon Bedrock and Google Cloud uses other SDK packages and credentials, and doesn't have every feature. It matters for the EU: a site that must keep processing there can't use Anthropic directly today. The port leaves room for `bedrock()` later.

### 5. A provider and key per bot: a resolver

**Recommended:** exactly the widening ADR-0042 prepared: `provider` also accepts `(context: { botId: string }) => ModelProvider | Promise<ModelProvider>`.

- **It gets the bot's ID and nothing else:** not the request, the visitor or the page. The ID comes from the bots the server registered, so a client can't steer the choice (ADR-0004). An app that serves many customers maps bot to customer itself, and core never learns that customers exist.
- **`openai({ apiKey, baseURL })` is a new factory**, for OpenAI with a key of its own. It keeps vector stores, moderation and voice, which run on that key. It needs an item store, and a file store for attachments.
- **There is no silent default.** Returning `undefined` is an error, not "use OpenAI": a missing key must not send one customer's conversations to another account. The same goes for a resolver that throws. The visitor sees `bot_unavailable`; the log names the bot and says the resolver failed, never the error's own text, which could hold a key.
- **Called for each operation that needs a model,** and not cached by askdare, so a rotated key works at once. The app caches its own lookups, and should return the same handle while the key is the same, since a new handle means a new client.
- **Startup checks** (ADR-0042, decision 4) run when a bot first gets a provider, once per bot and provider. A failed check answers `bot_unavailable`. `doctor` resolves every bot and runs the checks for all of them, so a deploy can find the problem first.
- **With a resolver, `conversations` must be an item store,** and `openaiConversations()` is refused: it is tied to one key. **Attachments need `files`:** `sweep()` deletes files without knowing which bot they came from, so it couldn't pick the key for OpenAI Files. Files a site sent there before it moved to a resolver expire by themselves after 30 days.
- **Changing a bot's key** loses reasoning and nothing else: Anthropic drops thinking from another account, and OpenAI removes reasoning items from another organisation (`organization_mismatch`), both without an error.
- **The model stays the bot's.** Model IDs differ between providers, so a bot that moves changes `model` and `provider` together.
- `openaiApiKey` beside a resolver is a `TypeError`, as beside a provider.

### 6. Services from another provider: named one by one

**Recommended:** `createChatHandler({ services: { transcription: openai({ apiKey }), moderation: openai({ apiKey }) } })`. Each entry accepts what `provider` accepts, a resolver included.

- **Never implied.** An `OPENAI_API_KEY` in the environment isn't enough: a site that chose Claude would otherwise send recordings or messages to a second company without having decided to. Without an entry, such a bot is refused at startup, and the message names the option.
- **`doctor`** checks each service's key and model, and states that this bot's audio or messages go to that provider.
- **Web search isn't a service.** At OpenAI it runs inside the model's own call, so a bot on Claude can't borrow it without a second model answering. Anthropic has its own, priced per search, which can become a capability later. Until then an app writes a tool.
- **Embeddings stay as they are:** Anthropic has none, so `openaiEmbedder()` (with its own `apiKey`) or the app's own `Embedder` serves the index. The docs must say that search queries still go to that provider.

### 7. Keys and logs

- Keys live in the closure behind an opaque handle, as in ADR-0042: printing the handle or an error shows none. They never enter the browser's configuration, the protocol, usage reports, admin records, `doctor`'s output or the console.
- **Anthropic's SDK reads environment variables that could undo this,** so the adapter sets each one itself: the key, no auth token, the address, `logLevel: 'off'` and `openTelemetry: false`. Otherwise one variable could send every customer's key to another address, or write conversations to a log or a trace.
- `ANTHROPIC_CUSTOM_HEADERS` can't be turned off by an option: the SDK always merges it, after the key, so it could replace the key. The adapter's own `fetch` lets only known headers through and sets the key's header last. Tests run with all these variables set.
- The address must be `https`, and redirects are refused, as in T51.
- Errors are logged as provider, bot, kind, status and request ID, never the message: Anthropic's validation errors can quote the request.
- A test sends a marked key through every failure and looks for it in logs, reports and responses.
- [THREAT_MODEL.md](../../THREAT_MODEL.md) gets an entry when this is built: keys of several customers in one process, a resolver that picks the wrong one, and a second company through `services`.

### 8. Usage and cost

- Tokens map as in S6a: `inputTokens` is Anthropic's input, cache reads and cache writes together. `dailyTokens` keeps its weights: a read at a tenth is a little strict for Claude, a write at full weight a little lenient.
- **No `costUsd` for Claude.** Anthropic returns tokens, not a charge, and askdare holds no price table. The dashboard uses the app's `prices`.
- **`AdminModelPrice` gets an optional `cacheWrite`.** Without it, writes are priced as plain input, 20 % below what Claude charges for them. Haiku 5.5 costs five times more for prompts above 100,000 tokens, which daily totals can't show. The docs say so.
- Reports and OpenTelemetry carry the adapter's `id` as the provider.
- **What it costs a site:** S6a's 20-turn conversation cost 0.25 USD on Opus 5.5, four times the estimate for OpenAI's mid-size model (in S15, the same questions cost 0.19 USD on Opus 5.6, 0.056 on Sonnet 5.6 and 0.0035 on Haiku 5.5), and knowledge answers started about twice as late.

### 9. Order of work, and a spike first

**A spike comes first** (done on 2026-12-25 as [S15](../../spikes/s15-claude-native/FINDINGS.md), for 2.32 USD), in `spikes/`, never merged into the library: a throwaway adapter behind the port of decision 1, on Haiku 5.5, Sonnet 5.6 and Opus 5.6. By S6a's costs (1.55 USD) we expect less than 10 USD, with a guard that stops before the limit. It must answer:

1. Do the rules of decision 3 hold with no 400: changed instructions, a changed tool, a missing file, notes during and after a turn, content read back from Postgres? How do they compare with `drop_block`?
2. Do reply options before the answer, the last step and citations (markers against `search_result`) work on these models? S6a's numbers are from Opus 5.5. Haiku 5.5 may ignore a note after tool results.
3. Is a conversation usable after a refusal, once the declined turn is left out?
4. Is the default output limit of 1,024 tokens enough? Thinking counts towards it and can't be turned off on Opus and Sonnet 5.6.

**Then the tasks,** each one pull request (S, M and L are relative sizes):

| # | Task | Size | After |
| --- | --- | --- | --- |
| 1 | The spike | S | This ADR, and the maintainer's go-ahead for its cost |
| 2 | The turn loop moves to core, with no change in behavior | L | ADR-0042's code merged |
| 3 | A provider per bot: the resolver, `openai()`, checks and `doctor` per bot | M | 2 |
| 4 | Native items with `covers`, notes and declined turns for providers that need them | M | 1, 2 |
| 5 | The public port, `modelProvider()` and the contract suite | M | 2, 4 |
| 6 | `@boldare/askdare-anthropic`: text, tools, reply options, caching, errors, keys, `doctor` | L | 1, 5 |
| 7 | Its attachments, knowledge and grader | M | 6 |
| 8 | `cacheWrite` in the admin prices | S | Nothing |
| 9 | `services` for voice and moderation | M | 3 |
| 10 | The fallback model | M | 3, 6; may slip |
| 11 | Docs, the threat model, a live test in the release gate (the prefix check on Sonnet or Opus, or on Haiku with the strict beta setting: by default Haiku accepts a broken prefix) | M | 6 to 9 |

Tasks 2 and 3 both change hot files, so they never run side by side. The rest of the roadmap's 0.10 (a longer verified list, `askdare migrate`, the EU recipe) doesn't wait for these.

### 10. A fallback model

**Recommended:** an option of the handler, off by default, and the last task of 0.10, so that it can slip without holding the release:

`fallback: ({ botId }) => ({ provider, model }) | undefined`

- **When:** the first model call of a turn failed as `temporary` (429, 5xx, 529, no connection), after the usual retries, and before anything reached the visitor or any tool ran. **Never** after a refusal, a blocked message or a configuration error: a fallback would hide a problem that needs a person. A spend limit counts as configuration.
- **What it costs:** the conversation goes to a second company, if the fallback is one. That is why the app names it. Native content is replayed only to the same provider, and the cache starts empty.
- **For how long:** the rest of that turn. The next turn tries the bot's own model again.
- **Needs an item store,** and is refused at startup without one: a conversation kept at OpenAI can't continue elsewhere. The fallback gets the same startup and `doctor` checks as the bot's provider.
- **Reports:** `model` and the provider are those that answered, and `fallbackFrom` names the one that didn't. The console counts such turns. A fallback call reserves its own budget.

### 11. State kept at a provider: not a third mode

**Recommended:** no. In 0.10 a bot that isn't on OpenAI's default runs on an item store. `openaiConversations()` stays the default for OpenAI, unchanged.

helping.io's `/v1` was the candidate. It fits less well than its description suggests:

| Question | `/v1` today (its docs, 2026-12-24) |
| --- | --- |
| Can askdare write its notes? | **Not with their authority.** A response's input refuses `developer`, `system` and `assistant` messages. A separate endpoint adds them to a conversation, but the model reads `developer` and `system` text as a user turn, not as an instruction. So a guardrail or handoff note would weigh as much as a visitor's words |
| Data processing agreement | On request, not public (ADR-0042) |
| Stated retention | Yes: until deleted. Raw provider requests are erased after 30 days |
| Delete API | Yes. Content is hidden at once and erased 30 days later, so an erasure request takes that long |
| Keys | A conversation belongs to the key that began it. Rotating the key keeps it; revoking the key ends it |
| `store: false` | 400 |

And for any provider like it:

- **ADR-0024 and the production path:** your own store is what the docs recommend. A second place for state means a second path through deletion, `sweep`, history, eval and the console.
- **IDs (ADR-0004)** would stay on the server, so this isn't the obstacle.
- **Resume (0027)** reads askdare's own log and wouldn't change. **Prompt versions (0039)** would work, since instructions go with each request. **Eval** already deletes its conversations, and would do so there.
- **The gain is small:** smaller requests between two servers. The model reads the same context at the same price.

**To reopen this,** a provider needs a public DPA, a stated retention period, an API that deletes, and a way to store notes with developer authority. `ConversationContext` already has `kind: 'provider'`, so nothing here closes the door. helping.io's stateless address remains a question of ADR-0042's list, not of this ADR.

### 12. Public surface for ADR-0006

- From `@boldare/askdare`: `modelProvider`, and the types `ModelAdapter`, `ModelCall`, `ModelEvent`, `ModelCapabilities`, `ModelFailure` and `AdapterDiagnoseRequest`, marked experimental, and `ModelProvider`, which moves here from `./next` and stays exported there. The optional `covers` on native items.
- From `./next`: `openai` and `OpenAIProviderOptions`; the resolver form of `provider`; the `services` and `fallback` options; `fallbackFrom` on the usage report.
- From `./testing`: the adapter contract suite.
- From `@boldare/askdare-anthropic`: `anthropic` and its option types.
- From `@boldare/askdare-admin`: `cacheWrite` on `AdminModelPrice`.
- The variable `ANTHROPIC_API_KEY`.

## What depends on ADR-0042

ADR-0042 is accepted, and OpenRouter ships in 0.9. Its probes passed on 2026-12-24.

| Part of this ADR | Depends on ADR-0042? | If ADR-0042 is rejected |
| --- | --- | --- |
| The `provider` option and the opaque `ModelProvider` (decision 5) | **Yes** | 0.9 introduces both, with OpenRouter |
| Startup checks per bot and provider, the four error kinds, `costUsd` | **Yes**; the code ships in 0.9 | That code moves here, without the OpenRouter preset: about one more medium task |
| `openRouter()` in a resolver or as a fallback | **Yes** | Left out. OpenAI and Anthropic remain |
| The port, native items, the prefix rule, the Claude adapter (1 to 4) | No: they rest on ADR-0024 and ADR-0026, both accepted | Nothing changes |
| Services, the fallback (6, 10) | Only through the `provider` type | As in the first row |
| State at a provider (11) | It uses 0042's vendor check | The table above stands by itself |

If the live run changes ADR-0042 without rejecting it, for example a model that fails, this ADR isn't affected: the run is about models on OpenRouter.

## Consequences

- **Existing users change nothing.** Without `provider`, a bot runs on OpenAI with `OPENAI_API_KEY` and OpenAI Conversations. Every addition is an optional option, field or package.
- **Moving the loop is the riskiest step**, in the file where the most rules meet. It lands first and alone, with no change in behavior: the recorded and unit tests pass without edits to what they expect.
- A site with an Anthropic contract uses it directly: one company fewer sees the conversations than through an intermediary, and the DPA is Anthropic's own.
- A site moving an existing bot to Claude needs its own conversation store, and its own index in place of a vector store.
- Two model SDKs have to be followed. Anthropic's API changed enough between S6a and today to add decision 3, so the adapter needs a live test in the release gate.
- Per-bot keys make the app responsible for storing them. The docs show a lookup, and warn against putting keys in the bots' definitions.

## What isn't confirmed

1. A real refusal. None came in 18 tries, so the spike only shows that a conversation goes on once a declined turn is left out. Output at high effort wasn't measured either.
2. That Anthropic never returns a charged amount: the API reference shows no such field, but no page says so outright.
3. The wording of Anthropic's error for a prompt that is too long. The classifier needs a recorded one.
4. Legal questions, such as whether Anthropic's DPA suits a given site. This is a developer's reading.

## Settled with the maintainer (2026-12-24)

Accepted with every recommendation. So:

1. The public port is one model call, and the turn loop moves to core.
2. A bot without a key is an error, never a silent move to OpenAI.
3. No third mode for state at a provider.
4. Anthropic directly has no EU option, and 0.10 ships with that. Bedrock or Google Cloud can come later.
5. Voice and moderation from another provider run only when the app names them.
6. The retry on another Claude model after a refusal is off by default and set per model.
7. The fallback model is 0.10's last task, and may slip.
8. The paid spike, for less than 10 USD, runs before task 4. Task 2 changes no behavior and task 8 doesn't touch Claude, so neither waits for it.

## Amended after the spike (2026-12-25)

Spike S15 answered decision 9's questions, and the maintainer accepted its 13 proposals. Samples are small, 4 to 6 runs per case. The decisions above are edited in place; what changed:

1. **Decision 3:** notes go after the last of the visitor's messages, not after the next one, and start with a fixed line (rules 3 and 4). The last step's note is required (rule 5). Tools are hashed sorted by name, a missing older block doesn't invalidate a later one, and switching models needs no rule (rule 2). `drop_block` isn't used.
2. **Decision 4:** the default output limit is 4,096 tokens, 1,024 on the forced last step. An account without credits is `bot_unavailable`, and `doctor` finds it with a token count. Calls that were cut off aren't stored, and an empty answer is an error. Reply options before the answer and askdare's `[k…]` markers are confirmed, with the real cost of the first.
3. **Decision 9:** the live test checks the prefix on Sonnet or Opus, because Haiku's defaults hide a broken one.
4. **Still open:** a real refusal, and output at high effort (see [What isn't confirmed](#what-isnt-confirmed)).

## Alternatives considered

- **Claude through OpenRouter only.** The least work, and it stays available. But OpenRouter would see every conversation; its strict routing leads to Claude at Google and Amazon, not at Anthropic, so a site's own Anthropic contract and its terms don't apply; buying credits costs 5.5 %; and Claude's exact content blocks don't fit the Responses format. It remains right for a site that wants many models under one key.
- **Anthropic's OpenAI-compatible endpoint.** No new SDK, but it speaks Chat Completions, not Responses; it has no prompt caching and refuses files; it ignores `strict` and `metadata`; and Anthropic calls it a way to test, not a production solution.
- **Publishing `ModelGateway` as it is** (ADR-0026's words). An adapter would have to reimplement the loop with approvals, budgets and append order. Its first bug there would be a security bug.
- **Claude inside core,** with the SDK as an optional peer. One package fewer, but every OpenAI user would carry its types and releases, and nothing would prove that the port works from outside.
- **Neutral items only, without native content.** Claude would lose its reasoning after each turn, and tool loops need the blocks within one.
- **Anthropic's format as the primary record.** ADR-0024 refused this for any provider: history, the console and a switch would each need a reader per vendor.
- **Always sending `drop_block`,** or never replaying thinking from earlier turns. The first depends on a beta. The second is simplest and stays the fallback; S15 showed that the hash works, so it isn't needed.
- **The provider in `defineBot`,** and **one handler per provider.** ADR-0042 refused the first, because a bot would carry a key. The second works today for two bots, not for a set of bots that changes.
- **The Vercel AI SDK as the layer for providers.** ADR-0002 and ADR-0026 refused it. askdare's rules for storage and the prefix check would still have to be written.
- **Message threads or Claude Managed Agents for state.** Neither is ZDR-eligible (Managed Agents only when self-hosted, under an older arrangement). Threads can't be read or deleted, and Managed Agents would replace askdare's loop.

## Sources

Read on 2026-12-24.

- **Anthropic, API:** [Messages](https://platform.claude.com/docs/en/api/messages/create), [errors](https://platform.claude.com/docs/en/api/errors), [versions](https://platform.claude.com/docs/en/api/versioning), [streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), [stop reasons](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons), [defining tools](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools), [token counting](https://platform.claude.com/docs/en/build-with-claude/token-counting), [effort](https://platform.claude.com/docs/en/build-with-claude/effort).
- **Anthropic, conversations:** [preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking), [prefix checks](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks), [changing tools or instructions](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/change-tools-or-instructions), [system messages in a conversation](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages), [compaction on demand](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand), [message threads](https://platform.claude.com/docs/en/build-with-claude/message-threads).
- **Anthropic, features:** [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [pricing](https://platform.claude.com/docs/en/about-claude/pricing), [search results](https://platform.claude.com/docs/en/build-with-claude/search-results), [files](https://platform.claude.com/docs/en/build-with-claude/files), [PDFs](https://platform.claude.com/docs/en/build-with-claude/pdf-support), [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), [refusals](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback), [declined turns in a stream](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals), [server-side fallback](https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback), [embeddings](https://platform.claude.com/docs/en/build-with-claude/embeddings).
- **Anthropic, data:** [data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention), [data residency](https://platform.claude.com/docs/en/manage-claude/data-residency), [workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces), [data processing addendum](https://www.anthropic.com/legal/data-processing-addendum), [sub-processors](https://trust.anthropic.com/subprocessors).
- **Anthropic, SDK:** [TypeScript SDK](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript), [OpenAI SDK compatibility](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk), and the source of [`@anthropic-ai/sdk`](https://www.npmjs.com/package/@anthropic-ai/sdk) 1.25.0 for the variables it reads.
- **OpenAI:** [reasoning](https://developers.openai.com/api/docs/guides/reasoning), its sections on responses that aren't stored and on reasoning items removed across requests.
- **helping.io:** [stateful and stateless](https://docs.helping.io/gateway/stateful-vs-stateless/), [creating a response](https://docs.helping.io/gateway/create-a-response/), [conversations](https://docs.helping.io/gateway/conversations/), [retrieving and deleting](https://docs.helping.io/gateway/retrieve-and-delete/), [API keys](https://docs.helping.io/getting-started/authentication/), [privacy policy](https://helping.io/legal/privacy/).
- **OpenRouter:** as read for [ADR-0042](0042-provider-profiles.md) on 2026-12-22.
