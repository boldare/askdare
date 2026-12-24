# ADR-0043: AI SDK UI and AG-UI on askdare's backend: adapters in the browser

- **Status:** Accepted on 2026-12-04 by the maintainer, with every recommendation (see "Settled with the maintainer"). Written in task 0.9-x3 with throwaway spike s13; built in 0.9 by i1 and i2. Decision 8 is amended below ("The API review of 0.9").
- **Date:** 2026-12-04
- **Related:** [ADR-0004](0004-threat-model.md) (the client never chooses history, tools or identifiers), [ADR-0006](0006-support-matrix-and-versioning.md) (public surface), [ADR-0011](0011-react-api-and-inline-chat.md) (a chat inside the app's page, same origin), [ADR-0015](0015-reply-options.md), [ADR-0017](0017-tool-renderers.md), [ADR-0019](0019-compliance-and-guardrails.md) (the AI notice), [ADR-0023](0023-human-check-and-react-budget.md) (the human check), [ADR-0027](0027-stream-resume.md), [ADR-0030](0030-handoff.md), [ADR-0031](0031-forms-and-leads.md), [ADR-0038](0038-tools.md) (approving a call). The roadmap's direction: askdare doesn't compete on chat UI primitives; it interoperates with AI SDK, AI Elements, assistant-ui and CopilotKit.

## Context

Teams that already build their chat UI with the Vercel AI SDK (`useChat`, AI Elements, assistant-ui's AI SDK runtime) or with an AG-UI client (CopilotKit, assistant-ui's AG-UI runtime) want askdare's backend behind it: the bot defined in code, its knowledge, tools, limits, budgets, handoff, forms and approvals. The maintainer chose both ecosystems for 0.9 (2026-12-02).

### What the two ecosystems expect (checked 2026-12-04)

Versions on npm that day: `ai` 7.1.0 and `@ai-sdk/react` 4.0.195; `@ag-ui/client` and `@ag-ui/core` 1.0.5; `@assistant-ui/react-ai-sdk` 1.4.25 (peer `ai` `^7.0.101`), `@assistant-ui/react-ag-ui` 0.1.13 (`@ag-ui/client` `^1.0.3`); `@copilotkit/react-core` 1.91.0 (`@ag-ui/client` 1.0.5, `rxjs` 7.8.1). Sources: the [stream protocol](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol), [transport](https://ai-sdk.dev/docs/ai-sdk-ui/transport), [tool usage](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-tool-usage) and [resume](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams) pages; AG-UI's [events](https://docs.ag-ui.com/concepts/events), [types](https://docs.ag-ui.com/sdk/js/core/types), [`AbstractAgent`](https://docs.ag-ui.com/sdk/js/client/abstract-agent), [tools](https://docs.ag-ui.com/concepts/tools) and [interrupts](https://docs.ag-ui.com/concepts/interrupts) pages; and, where the pages are vague, the published `.d.ts` and source of `ai` 7.1.0 and `@ag-ui/client` 1.0.5.

- **AI SDK UI.** `useChat` keeps the messages. Its `ChatTransport` has `sendMessages({ trigger: 'submit-message' | 'regenerate-message', chatId, messageId, messages, abortSignal, headers?, body?, metadata? })`, which answers a `ReadableStream` of UI message chunks, `reconnectToStream({ chatId })`, which answers a stream or `null`, and an optional `resumeStreamIsReplay`. `DefaultChatTransport` posts every message to the server, which answers SSE with `x-vercel-ai-ui-message-stream: v1`. Chunks: `start`, `start-step`, `text-*`, `reasoning-*`, `source-url` (`sourceId`, `url`, `title?`), `source-document` (`sourceId`, `mediaType`, `title`), `file`, `data-<name>` (`id?`, `data`, `transient?`; a later part with the same `id` replaces the earlier one), `tool-input-*`, `tool-output-available`, `tool-output-error`, `tool-approval-request` (`toolCallId`, `approvalId`, `reason?`), `tool-output-denied`, `finish-step`, `finish` (`finishReason?`, `messageMetadata?`), `message-metadata`, `abort`, `error` (`errorText`). Tool approval in 7.x: a tool part goes to `approval-requested`, the app calls `addToolApprovalResponse({ id, approved })`, the part goes to `approval-responded`, and `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses` calls `sendMessages` again with that assistant message last. When a stream fails, `useChat`'s `error` is the very error the stream failed with (`AbstractChat.makeRequest` rethrows it).
- **AG-UI.** An agent's `run(input: RunAgentInput): Observable<BaseEvent>` (rxjs) gets `threadId`, `runId`, `messages`, `tools` (the client's own tools), `context`, `state`, `forwardedProps` and `resume?`, and emits `RUN_STARTED`, `TEXT_MESSAGE_*`, `REASONING_*`, `TOOL_CALL_START`/`ARGS`/`END`/`RESULT`, `STATE_*`, `MESSAGES_SNAPSHOT`, `ACTIVITY_*`, `CUSTOM` (`name`, `value`), `RUN_FINISHED` (`result?`, `outcome?`) and `RUN_ERROR` (`message`, `code?`). `HttpAgent` posts `RunAgentInput` to a server; a subclass of `AbstractAgent` can run anything in the browser. Interrupts are in the 1.0.5 types (`RunFinishedInterruptOutcome`, `Interrupt` with `id`, `reason`, `toolCallId?`, `message?`, `responseSchema?`, `expiresAt?`, and `ResumeEntry` in the next run), although the events page still marks them draft. `connect(input)` lets a client restore a thread. There is no source or citation type.

### The constraint

Both ecosystems assume the client owns the conversation: AI SDK's default transport posts the whole history, and AG-UI's input carries history, tools, state and context. askdare's server never takes history, tools, instructions, a model or a conversation ID from the client (ADR-0004); the conversation is the server's, behind a resume token. A server endpoint that spoke either protocol as designed would have to ignore most of its input or trust it.

### Spike s13 (throwaway branch, never pushed or merged)

On a local branch, a `ChatTransport` and an `AbstractAgent` subclass of about 200 lines each, both built on core's internal `ChatClient` (`chat/chat-client.ts`) imported from source:
- **Unit runs** on recorded askdare streams: AI SDK's `readUIMessageStream` built the expected parts; AG-UI's `runAgent`, which applies AG-UI's own event verifier, accepted every event sequence and built `agent.messages`.
- **Live runs** against `next dev` in `site/` with `e2e/servers/mock-openai.mjs` (bot `halo`): text, a tool card (`[card]`), a form (`[form]`), a handoff with its form (`[handoff]`), an approval card (`[book]`) approved through the AI SDK path and declined through the AG-UI interrupt, and the history after it. Each request carried only the newest message; a system message, client tools and context in the input never left the browser.
- **Findings that shape the decision:**
  1. An answer to an approval must continue the card's UI message: a `start` chunk with a new `messageId` resets the message in `readUIMessageStream`. The server's own `tool.status` for the approved call then settles the card in place; a declined call needs a `tool-output-denied` from the transport.
  2. A step's `tool.ui` events come after all its `tool.status` events, so a call's output is known only when the step settles: the transport holds `done` until the next event that isn't `tool.ui`, `form` or `tool.approval`.
  3. A stream that fails with a custom error class keeps its fields in `useChat`'s `error`, so `code`, `retryAfterMs` and the text key survive without a custom part.
  4. `ChatClient` plus the protocol's validation is 5.8 KB gzipped in a browser build; each adapter with it is 7.4 KB (AI SDK) and 6.9 KB (AG-UI), with `ai`, `@ag-ui/*` and `rxjs` external.
  5. An event that fails validation is dropped, and the turn then ends without `message.end`, so the client resumes; a fixture with a malformed rating key showed it. The adapters inherit `ChatClient`'s resume and its tolerance of unknown events.

## Decision

### 1. The translation lives in the browser, over askdare's protocol

**Two browser adapters, one per ecosystem, talk to askdare's existing endpoints with its access and resume tokens and translate its SSE events.** Each sends only what a visitor does now: the newest user message (its text and files), the answer to an approval card, a form submission, a rating, a handoff request. Everything else the client library holds (earlier messages, system messages, client tools, state, context, `forwardedProps`, `body`, `headers`, `metadata`) stays in the browser.

- **No server or protocol change.** Protocol version 1 stays as it is, and nothing new reaches ADR-0004: the server sees the same requests as from askdare's own chat.
- **Not a server endpoint that speaks the UI message stream or `RunAgentInput`.** It would have to discard the history, tools and state it is sent, which makes it a protocol that only looks standard, and it would still need askdare's sessions, tokens and resume, so a client would need askdare-specific code anyway. What it would gain is AG-UI's server-to-server use (an orchestrator calling askdare as one agent among many), which isn't a 0.9 goal: it is under Later, with its own decision on authentication.
- **What "the newest message" means.** AI SDK: the last message when it is the user's; or, when it is an assistant message with a part in `approval-responded`, that approval. AG-UI: `resume` when present, else the last message when it is the user's. Anything else (`regenerate-message`, a last message from the assistant without an approval answer) is refused with `invalid_input` before any request.

### 2. Both build on core's `ChatClient`, bundled, not exported

**The add-ons bundle core's internal `ChatClient` and the protocol's validation at build time, through a private workspace package.** Option (c) of the brief, with one implementation: the private package `packages/askdare-client` (`"private": true`, never published) re-exports `ChatClient`, `memoryStorage`, `browserStorage` and the protocol's event types from core's source, and each add-on's `tsdown` inlines it (`noExternal`). The add-ons' `.d.ts` never names its types.

- **Why not (a), each add-on its own client.** Sessions with renewal and the human check, identity, the resume policy of ADR-0027, history pages and validation are about 750 lines in `chat-client.ts` and 340 in `protocol/validate.ts`, with 1,000 lines of tests. Two more copies would drift from the server, and every protocol change would land three times.
- **Why not (b), `@boldare/askdare/client` as public API.** `ChatClient` was designed for askdare's own chat: its options (`SafeStorage`, `translate`, the widget's language switch) and its event callback would become API under ADR-0006 and need their own size budget, and `chat/*`, a hot file for c1, b1 and h2 in 0.9, would change under an API freeze. (b) stays open: if Vue, Svelte or vanilla users ask for a framework-free client, the private package becomes a public entry later, which is additive.
- **What it costs.** No public surface and no change to hot files now. `chat/chat-client.ts`, `chat/storage.ts` and `protocol/*` gain two consumers: a change there must keep the add-ons' tests green, which `pnpm check` runs. An add-on ships the `ChatClient` of the commit it was built from, and a server on a newer protocol version answers "please reload", as for the widget. An app that uses both `@boldare/askdare/react` and an adapter loads the client twice (5.8 KB gzipped); the docs say not to combine them on one page.

### 3. Two packages

| | `@boldare/askdare-ai-sdk` | `@boldare/askdare-ag-ui` |
| --- | --- | --- |
| Export | `askdareTransport(options)` | `AskdareAgent`, a subclass of `AbstractAgent` |
| Peers | `ai` `^7.1.0`; `@boldare/askdare` (the same minor) | `@ag-ui/client` `^1.0.5`, `rxjs` `^7.8.1`; `@boldare/askdare` (the same minor) |
| Not a peer | React, `@ai-sdk/react` (the app's) | React, CopilotKit, assistant-ui (the app's) |
| Size (spike, gzipped, peers external) | 7.4 KB | 6.9 KB |

- **Ranges.** `ai` 7.1.0 and `@ag-ui/client` 1.0.5 are the versions s13 checked. i1 and i2 test the lowest and the latest of each range in CI and widen a range only on a passing run. `rxjs` is a peer because `@ag-ui/client` doesn't re-export `Observable`, and the agent's `Observable` must be the one the client subscribes to; i2 checks it under pnpm's strict layout.
- **Types.** Their `.d.ts` may name `ai`'s and `@ag-ui/*`'s types and core's public types. Core's `.d.ts` never names them, and `check-dts-no-leak` keeps checking `openai` and `next` in the add-ons too.
- **Options, the same in both:** `config`, the value `getChatConfig` returns, as `Root` takes it (base path, bot, language, human check, forms, texts); `storage?` (default `localStorage`, the same keys as askdare's own chat, so the widget and an adapter on one origin share the conversation); `humanToken?` (decision 5); `fetch?` for tests. Methods beside the protocol of each ecosystem: `loadHistory({ before? })`, `rate(handle, rating, comment?)`, `submitForm(handle, values)`, `handoff()`, `identify(token | null)`, `setLocale(tag)`, `deleteConversation()`, each a thin call to `ChatClient`.

### 4. The mapping, feature by feature

"Custom" is a namespaced part or event of askdare's: `data-askdare-*` parts in the AI SDK, `askdare.*` names for `CUSTOM` events in AG-UI. Their payloads are the protocol's, so `docs/protocol.md` documents them once.

#### AI SDK UI (`UIMessageChunk`)

| askdare | Chunks the transport emits | How |
| --- | --- | --- |
| `conversation.created`, `user.ack` | none | `ChatClient` stores the resume token; the UI keeps `useChat`'s own message IDs |
| `message.start` | `start` (`messageId`), `start-step` | Mapped. An approval's answer: `start` without `messageId` and no `start-step`, so the card's message continues (finding 1) |
| `reasoning` | `reasoning-start`, `reasoning-end`, no delta | Mapped: an empty reasoning part, which AI Elements shows as "Thinking". askdare never sends reasoning content |
| `text.delta` | `text-start`, `text-delta`, `text-end` | Mapped. Markdown, untrusted: decision 5 |
| `citation` | `source-url` (`sourceId: "<index>"`, `url`, `title`), or `source-document` (`mediaType: 'application/octet-stream'`, `title`) without `url` | Mapped. The `[n]` markers stay in the text, and `sourceId` is `n` |
| `tool.status` `running` | `tool-input-available` (`toolCallId`, `toolName`, `input: {}`) | Mapped to a `tool-<name>` part. Arguments never leave the server, so `input` is always empty |
| `tool.status` `done`, `tool.ui` | `tool-output-available`, `output` the `tool.ui` data or `null`, once the step settles | Mapped (finding 2). Tool cards are `tool-<name>` parts the app renders by name, AI SDK's idiom for generative UI; the app types them in its `UIMessage` |
| `tool.status` `error` | `tool-output-error`, a generic `errorText` | Mapped |
| `replies` | `data-askdare-replies` (`items`), id `<messageId>:replies` | Custom. A click is `sendMessage({ text })` |
| `handoff` | `data-askdare-handoff` (`state`), id `<messageId>:handoff`, so the final state replaces `requested` | Custom. The button is `transport.handoff()`, which answers `{ state, form? }` for the app's own state |
| `form` | `data-askdare-form` (`callId`, `name`, `handle`, `purpose`), id `callId` | Custom. Fields come from `config.forms`; sending is `transport.submitForm(handle, values)` |
| `tool.approval` | `tool-input-available`, then `tool-approval-request` (`approvalId` the handle, `reason` the summary) | Mapped to AI SDK's own approval: the part is `approval-requested`, the app calls `addToolApprovalResponse` with `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses`, and the transport sends `approval: { handle, approve }`. A decline adds `tool-output-denied`. A response `reason` isn't sent: askdare takes none. An expired card fails with `not_found` |
| `message.end` | `finish-step`, `finish` with `finishReason` (`completed` → `stop`, `max_output_tokens` → `length`, `content_filter` → `content-filter`, others → `other`) and `messageMetadata.askdare` (`reason`, `feedback?`) | Mapped |
| `error`, or a refused request | the stream fails with `AskdareError` (`code`, `message` in the visitor's language when the key has a text, `key?`, `params?`, `retryAfterMs?`) | Mapped (finding 3): `useChat`'s `error` is that `AskdareError` |
| Attachments | `file` parts of the newest message are read (`data:` or `blob:` URL) and sent through `POST /attachments`; the handles go with the message | Mapped, for the kinds and sizes `config.attachments` allows; a refused file fails before the message is sent. After a reload, only the count: `metadata.askdare.attachments` |
| Ratings | `metadata.askdare.feedback` on answers | `transport.rate(handle, rating, comment?)` |
| A dropped connection | none: `ChatClient` resumes inside the same stream (ADR-0027) | Mapped. `reconnectToStream` answers `null` and `resumeStreamIsReplay` is `false`; `useChat`'s `resume` isn't needed |
| History on reload | `transport.loadHistory({ before? })` answers `{ messages: UIMessage[], before? }` with the same parts as live | Mapped. The answer to an approval is merged into the card's message, as it streamed |
| Language | `setLocale(tag)`, then new texts from `GET /config` | Mapped |
| `regenerate-message`, editing an earlier message | refused with `invalid_input` | Not available: the server keeps one linear conversation |
| Client tools (`onToolCall`, `addToolOutput`) | never called | Not available: tools are the server's (ADR-0004) |

#### AG-UI (`BaseEvent`)

| askdare | Events the agent emits | How |
| --- | --- | --- |
| The turn | `RUN_STARTED`, then `RUN_FINISHED` (`result: { reason, feedback? }`) or `RUN_ERROR` | One run is one askdare turn |
| `conversation.created`, `user.ack`, `message.start` | none | The assistant message starts with its first text or tool call |
| `reasoning` | `REASONING_START`, `REASONING_END`, without `REASONING_MESSAGE_*` | Mapped; no content |
| `text.delta` | `TEXT_MESSAGE_START` (`role: assistant`), `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END` | Mapped |
| `citation` | `CUSTOM` `askdare.citation` (`messageId`, `index`, `title`, `url?`) | Custom: AG-UI has no citation type |
| `tool.status` `running` | `TOOL_CALL_START` (`toolCallId`, `toolCallName`, `parentMessageId`), `TOOL_CALL_END`, no `TOOL_CALL_ARGS` | Mapped; arguments stay on the server |
| `tool.status` `done`, `tool.ui` | `TOOL_CALL_RESULT`, `content` the JSON of the `tool.ui` data or `null`, once the step settles | Mapped. CopilotKit and assistant-ui render tool calls by name with their result |
| `tool.status` `error` | `TOOL_CALL_RESULT`, `content` `{"status":"error"}` | Mapped |
| `replies`, `handoff`, `form` | `CUSTOM` `askdare.replies`, `askdare.handoff`, `askdare.form`, with the event's fields | Custom; a reply click is a new user message, the rest are agent methods as in the AI SDK table |
| `tool.approval` | `TOOL_CALL_START`, `TOOL_CALL_END`, then `RUN_FINISHED` with `outcome: { type: 'interrupt', interrupts: [{ id: handle, reason: 'tool_call', toolCallId, message: summary, responseSchema: { approved: boolean }, expiresAt }] }` | Mapped to AG-UI's interrupt. The next run's `resume: [{ interruptId, status: 'resolved', payload: { approved } }]` sends the approval; `cancelled` declines. Live-checked with `@ag-ui/client` 1.0.5 |
| `message.end` | `TEXT_MESSAGE_END` | Mapped; reason and rating handle in `RUN_FINISHED.result` |
| `error`, or a refused request | `RUN_ERROR` (`message`, `code`), with `key`, `params` and `retryAfterMs` in `metadata.askdare` | Mapped |
| Attachments | image and document parts of the newest `UserMessage` (`data` or `url` sources) are uploaded as in the AI SDK table | Mapped |
| A dropped connection | none: `ChatClient` resumes inside the run | Mapped |
| History on reload | `connect()` emits `MESSAGES_SNAPSHOT` (assistant messages with `toolCalls`, tool messages for cards, askdare's other fields in each message's `metadata.askdare`), then `RUN_FINISHED`, with the interrupt when the latest card is pending | Mapped; `connectAgent()` restores the thread |
| `threadId` | never sent | The conversation is the resume token in the browser, one per bot as in the widget. A `threadId` the agent hasn't seen starts a new conversation |
| `tools`, `context`, `state`, `forwardedProps`, earlier `messages` | never sent; a development warning when `tools` isn't empty | Not available, by design (ADR-0004). No `STATE_*` events |

### 5. What the app must still provide

askdare's own chat guarantees these; a third-party UI doesn't, so the adapters' docs require them, and the example pages and their e2e tests show each one:
- **The AI notice** (ADR-0019, EU AI Act art. 50): `config.widget.texts['disclosure.text']` with `config.widget.disclosure.privacyUrl`, visible before the first message, unless the bot sets `disclosure: false`. The e2e test asserts it.
- **Safe rendering:** answers are untrusted Markdown: no raw HTML, links only through an http(s) and `mailto:` check, no remote images unless the app allowlists them (ADR-0004, `THREAT_MODEL.md`). The example configures AI Elements' Markdown rendering that way. Reply items, form texts, handoff states, approval summaries and tool data are plain text, never Markdown or HTML (ADR-0015, ADR-0017, ADR-0031, ADR-0038).
- **Accessibility:** focus, labels, a polite live region for new answers and statuses. The examples run axe in e2e as the site's other pages do.
- **The human check** (ADR-0023): when `config.humanCheck` is set, the app renders the Turnstile challenge with `config.humanCheck.siteKey` and passes `humanToken`; the adapter throws at construction without it.
- **Tool cards:** components chosen by tool name in the app's UI (AI SDK tool parts, CopilotKit's or assistant-ui's tool renderers), not `toolRenderers`, which belongs to askdare's React entry. ADR-0017's rule stays: render `data` as text, links through a URL check, and a click is a visitor message.

### 6. Embedding and origin

The adapters run in the app's own page, on the chat route's origin, as `Root` does (ADR-0011). The server keeps refusing cross-site `POST` and `DELETE` with `401`, so a page on another origin can't use them, and no CORS is added. They don't run inside the widget's iframe, and the widget doesn't change. Storage is first-party `localStorage` under askdare's existing keys, with the same fallback to memory.

### 7. Testing

- **Unit tests in each add-on** on recorded streams: one fixture per feature (text, reasoning, citations with and without URL, a tool card, a status-only tool, a failed tool, replies, handoff, forms, an approval approved and declined, every `message.end` reason, every error code, a resumed stream), recorded once from the e2e mock and kept in the private package, so both add-ons read the same streams. The AI SDK side runs them through `readUIMessageStream`; the AG-UI side through `runAgent`, whose verifier rejects an invalid sequence. Both assert that nothing but the newest message leaves the browser, with history, system messages, tools and state in the input.
- **A coverage test:** each add-on lists the protocol event types it maps, and fails when `PROTOCOL_EVENT_TYPES` has one it doesn't list. A new event, such as live chat's in h1, then gets a deliberate mapping.
- **e2e on the site,** against the OpenAI mock like the rest: `site/app/examples/ai-sdk/` with `useChat` and AI Elements, and `site/app/examples/ag-ui/` with assistant-ui's AG-UI runtime (question 4), each covering text, citations, a tool card, replies, a form, handoff, an approval approved and declined, a reload, the AI notice and axe.

### 8. Public surface, for 0.9's z1

- **`@boldare/askdare-ai-sdk`:** `askdareTransport`, `AskdareTransportOptions`, the returned `AskdareTransport` type (the `ChatTransport` and the methods of decision 3), `AskdareError`, `AskdareUIMessage` (a `UIMessage` typed with askdare's metadata and data parts); the data part names `data-askdare-replies`, `data-askdare-handoff` and `data-askdare-form` with their payloads, and `metadata.askdare`.
- **`@boldare/askdare-ag-ui`:** `AskdareAgent`, `AskdareAgentOptions`, the same methods; the `CUSTOM` names `askdare.citation`, `askdare.replies`, `askdare.handoff` and `askdare.form` with their values; `RUN_FINISHED.result`, `metadata.askdare` on `RUN_ERROR` and the interrupt's shape (`reason: 'tool_call'`, payload `{ approved }`).
- **Core:** nothing at runtime. The adapters take what `getChatConfig` returns; that type is reachable today only as `ReturnType<typeof getChatConfig>`, and z1 decides whether to export it by name as `ChatConfig`. *Closed on 2026-12-24: `@boldare/askdare/next` and `@boldare/askdare/react` have exported `ChatConfig` since before 0.9.*

## Consequences

- **Teams on AI SDK UI or AG-UI get askdare's backend without giving up their UI,** and askdare's guarantees on the server stay whole: the client still chooses nothing ADR-0004 forbids.
- **What the UI guarantees moves to the app:** the AI notice, safe rendering, accessibility and the human check. The docs make them requirements, the examples show them, and askdare can't enforce them in someone else's components.
- **Some of each ecosystem doesn't work with askdare:** regenerating, editing an earlier message, client tools, AG-UI state and several threads per visitor. The docs list them, and the adapters refuse or ignore them rather than fake them.
- **Two more packages to release and keep current** with ecosystems that change monthly (`ai` 5, 6 and 7 all still get releases). The ranges are narrow on purpose, and i1 and i2 add `ai@latest` and `@ag-ui/client@latest` to the nightly canary.
- **`chat/chat-client.ts` and `protocol/*` gain two consumers** without becoming public: a change there runs the add-ons' tests too.
- **No change to core, the protocol, the hot files or the React budget in 0.9.**

## Settled with the maintainer (2026-12-04)

The draft left these questions open, each with a recommendation. The maintainer accepted all six as recommended ("Yes, accept all"), and the decisions above are written that way.

1. **Where does the translation live?** Settled: in the browser, over protocol version 1 (decision 1). A server endpoint that speaks either protocol goes under Later, for AG-UI's server-to-server use.
2. **What do the adapters build on?** Settled: core's `ChatClient`, bundled through a private workspace package (decision 2, option c). Not (a), a client in each add-on, nor (b), a public `@boldare/askdare/client` now.
3. **Packages and ranges?** Settled: `@boldare/askdare-ai-sdk` with peer `ai` `^7.1.0`, and `@boldare/askdare-ag-ui` with peers `@ag-ui/client` `^1.0.5` and `rxjs` `^7.8.1`, each released by hand from 0.1.0 like the other add-ons.
4. **Which AG-UI client for the example page and e2e?** Settled: assistant-ui's AG-UI runtime (`@assistant-ui/react-ag-ui`), which runs a local agent with no server runtime. CopilotKit is checked by hand in i2 and documented if it works without its own runtime server.
5. **Approvals as each ecosystem's own mechanism?** Settled: yes, AI SDK's tool approval parts and AG-UI's interrupts, as the spike ran them. The fallback, if a client doesn't support AG-UI interrupts yet, is a `CUSTOM` `askdare.approval` event and an `approve(handle, approve)` method on the agent; i2 reports which clients need it.
6. **One conversation per bot per browser, shared with the widget?** Settled: yes, the same storage keys, so switching UIs keeps the conversation; a new AG-UI `threadId` starts a new one, as "New chat" does in the widget.

## Alternatives considered

- **Server endpoints that speak the UI message stream and `RunAgentInput`** (`createChatHandler` serving `POST /ai-sdk` and `POST /ag-ui`). Standard clients would work with `DefaultChatTransport` and `HttpAgent` unchanged, but the endpoints would discard the history, tools and state they are sent, still need askdare's session and resume tokens in headers or `body`, and add a second and third wire format to the protocol's versioning. The gain, AG-UI's server-to-server use, isn't wanted in 0.9.
- **The UI message stream as askdare's own protocol, version 2.** One fewer translation for AI SDK users, but it would tie askdare's wire format and its versioning to the AI SDK's releases, leave AG-UI to translate anyway, and break every deployed widget.
- **Translating on the server and keeping the client's history as a hint.** Rejected by ADR-0004: history from the client is untrusted input the model would read as its own past.
- **One package for both ecosystems** (`@boldare/askdare-interop`). Fewer packages, but each app would install the other ecosystem's peers or get warnings, and the two change on different schedules.

## As built in 0.9-i1

Amended on 2026-12-15 (task i1, `@boldare/askdare-ai-sdk`), where the code differs from or adds to the decisions above:
- **Decisions 5 and 7, the example's components:** the site builds its own components in AI Elements' shape (`Conversation`, `Message`, `MessageResponse`, `Sources`, `Reasoning`, `Tool`, `Confirmation`, `Suggestions`, `PromptInput`) in `site/components/ai-elements/`, in plain CSS, and renders answers with Streamdown, AI Elements' renderer. AI Elements itself is shadcn/ui on Tailwind, copied from a registry the build containers can't reach, and the site has no Tailwind. The maintainer accepted this for i1. Real AI Elements come later as an example app of their own, `examples/nextjs-ai-elements`. The page lives in `site/app/(site)/examples/ai-sdk/` (the `(site)` route group adds no segment) and is served at `/examples/ai-sdk`.
- **Decision 5, safe rendering:** `MessageResponse` imports `Streamdown` from `streamdown/core`, which escapes raw HTML (the `streamdown` entry registers rehype-raw and renders it). It sets `linkSafety={{ enabled: false }}` so links stay `<a>` elements, a `urlTransform` that keeps only absolute `http:`, `https:` and `mailto:` URLs, and `disallowedElements={['img']}`. `streamdown/core` first shipped in Streamdown 2.8.3.
- **Decision 8, `ChatConfig`:** imported by name from `@boldare/askdare/next`, which already exports it. The note in decision 8 that it is reachable only as `ReturnType<typeof getChatConfig>` is stale.
- **Decision 3, the methods' results:** `loadHistory` resolves to `{ messages, before? }`, without reasoning or tools that had no card, which the history doesn't keep. `rate` resolves to the error text to show, or `undefined`. Unlike askdare's own chat, the transport keeps no ratings entry in storage: `storage` holds the resume token only, and an app that shows ratings again after a reload keeps them by `feedback.key`. `submitForm` resolves to `{ state: 'sent', handoff? }`, `{ state: 'open', errors?, error? }` (the errors are text keys) or `{ state: 'expired' }`, reading `POST /forms` as the widget's store does (`409` is sent, `404` expired). `handoff` resolves to `{ state, form? }` or `{ error }`, checked with `parseEvent` as the store does. `identify` resolves to true when the stored conversation is gone from the browser. `setLocale` resolves to `{ widget, forms? }`, or `undefined` when the texts can't be loaded or a later switch overtook it. `askdareTransport` and `AskdareTransport` take the app's tool types as a type parameter, so `loadHistory` returns the `AskdareUIMessage<TOOLS>` that `useChat` holds.
- **Decision 4, additions to the AI SDK table:**
  - `data-askdare-form` carries `state`: `open` live, and the history's state after a reload. `handle` is there only while the form is open.
  - `tool-input-available` carries `providerExecuted: true`, so `useChat` never calls the app's `onToolCall` for askdare's tools, as the table's last row requires.
  - A step's held outputs (finding 2) also wait through the step's other `tool.status` events. The server sends every call's `running`, then each `done` as it finishes, before any `tool.ui` of the step (`executeCalls`), so settling on a sibling's `done` would lose a card's data. The hold is `StepTools` in the private package, for both adapters.
  - A card can still come after its call settled. A bot with output checks (`onOutput` or `moderation.output`) holds `tool.ui` back to the turn's end while reasoning and tool status stream, so a reasoning model's next step settles the call with `null` first. When the checks pass, the card goes out as a second `tool-output-available` for the same call, which updates its part in place, as askdare's own chat attaches a late card. A failed or declined call's part doesn't change, and a later `null` or a second card never replaces a card's data.
  - A source part doesn't end the open text part. Citations arrive in the middle of the text, and a new text part there would cut its Markdown in two.
  - In the history, an approval card is a tool part in `approval-requested` (its fresh handle as `approval.id`), `output-available` (the run's card data or `null`), `output-denied`, or `output-error` with the `approval.expired` text. A settled card's `approval.id` is its call ID, since only a pending card has a handle.
  - `sendMessages` refuses an edit by its `messageId`. `useChat` sends an edited message with `trigger: 'submit-message'` and that user message's `messageId`, and a new one without a `messageId`.
- **Amended on 2026-12-16, after a manual check of 0.9-i1:**
  - An approval refused or lost before its answer started fails the stream after a chunk that settles the card as askdare's own chat does: `tool-approval-request` with the same handle, so the visitor can answer again, or `tool-output-error` with the `approval.expired` text for `not_found`. One answered before (`error.approvalAnswered`) stays as it is.
  - An approved card whose call reported no status by `message.end` settles with `null`, so `sendAutomaticallyWhen` never sends the same approval in a loop.
  - `data:` URLs of file parts are decoded in the transport, not fetched: a page whose `connect-src` is `'self'`, as docs/react.md advises, blocks the fetch.
  - `identify`, when it resolves to true, and `deleteConversation` end the answers and history loads under way with an `AbortError`, as askdare's own chat stops them on a change of identity. Otherwise the previous visitor's answer would come back into the messages the app just cleared.
- **Decision 2, the private package:** `packages/askdare-client` re-exports core's source by relative path, with `SessionRefused` added for the history's errors, and holds `StepTools`. Its `testing` entry adds the recorded streams and a fake server that answers with them. The add-on's build inlines it and is minified, so no comment or source path names it, and `scripts/check-dts-no-leak.mjs` fails on an import of it in a `.d.ts`. Measured: 9,017 bytes gzipped with `ai` external. The spike's 7.4 KB had no history mapping, uploads or methods.
- **Decision 7, the streams:** recorded from the site against the mock, with the `support` bot: text, `[cite]`, `[card]`, `[options]`, `[handoff]`, `[form]`, `[book]` and its approved and declined answers. Written by hand in the same wire format: reasoning, a status-only tool, a failed tool, every `message.end` reason and an `error` for every code. The mock gained a `[cite]` trigger: one `url_citation` and one `file_citation` for a file the bot doesn't know, sent while streaming and kept in the stored item, so the history has them too.
- **The threat model:** T23 now covers the transport: tokens in the page as with `Root`, the transport sending nothing the widget doesn't, and model output rendered by the app's own components. No new entry.
- **Ranges (decision 3):** the workspace pins the lowest of the range, `ai` 7.1.0 with `@ai-sdk/react` 4.0.195, which `pnpm check` and the e2e tests use. CI's `ai-sdk (ai@latest)` job and the nightly canary test the newest `ai` and `@ai-sdk/react`, and Dependabot leaves both alone.
- **Amended on 2026-12-24, after a review of live chat (ADR-0044):** both adapters' history dropped `author: 'person'`, so a team member's messages read as the bot's after a reload. They now carry `author`, and `name` when the bot shows names, in `metadata.askdare`; in the AI SDK's, such a message is always one of its own, never part of an approval card's. The adapters still don't carry live chat, and their docs say what happens when a bot with it hands off.

## As built in 0.9-i2

Amended on 2026-12-16 (task i2, `@boldare/askdare-ag-ui`), where the code differs from or adds to the decisions above:
- **Decisions 5 and 7, the example:** `site/app/(site)/examples/ag-ui/`, served at `/examples/ag-ui` (the `(site)` route group adds no segment). assistant-ui's AG-UI runtime (`@assistant-ui/react-ag-ui` 0.1.15 with `@assistant-ui/react` 0.15.40) and its unstyled primitives, with the site's components in `components/ai-elements/` and `MessageResponse` for answers. It restores the thread with a history adapter whose `load()` resolves with `unstable_resume: true`, so assistant-ui calls `connectAgent()`. assistant-ui keeps an empty assistant message after restoring an empty thread, and the example renders nothing for it.
- **Decision 4, `connect`:** `RUN_STARTED` comes first, since AG-UI's verifier requires it, then `MESSAGES_SNAPSHOT` of the latest history page and `RUN_FINISHED`. The table above omits `RUN_STARTED`. Each stored message is a message of its own (unlike the AI SDK transport, no answer merges into its card's message), and the run of an approved card, stored on the answer that follows it, gives the card's tool result.
- **Decision 4, the interrupt:** `responseSchema` is the JSON Schema `{ type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] }`, which the table's `{ approved: boolean }` stands for. `expiresAt` is the time the card arrived plus 10 minutes. A card `connect` restores has none, since the history doesn't say when its handle was issued.
- **Decision 4, tool results:** every call's result is a tool message with the ID `<callId>:result`, live and in the history. A declined or cancelled card gets `{"status":"declined"}` right after `RUN_STARTED`. A cancel that sends a new user message instead gets `{"status":"expired"}`, as the server expires the card. A declined or cancelled answer the server refuses with `not_found` (the card expired) gets a second result, `{"status":"expired"}`, and ends with `RUN_FINISHED`, so a cancel always gets past an expired card. An approval it refuses still fails with `RUN_ERROR`. A call still open at `message.end` settles with `null`, since a client takes a call without a result for a client tool that waits for the app.
- **Decision 4, `RUN_ERROR`:** `message`, `code` and `metadata.askdare` (`key`, `params`, `retryAfterMs` when the error has them), without `threadId` and `runId`: AG-UI 1.0.5's `RunErrorEvent` has neither, and its verifier strips unknown fields with a warning.
- **Settled question 6, the `threadId`:** the conversation belongs to the first `threadId` the agent runs or connects with, so a page load with a fresh random `threadId` keeps the stored conversation. A run or `connect` with another `threadId` resets the stored conversation first and becomes the current one. Going back to an earlier `threadId` starts another conversation. `clone()` shares the client, the storage, the current `threadId` and the record of sent messages, kept beside the agent in a `WeakMap`, since AG-UI's `clone()` copies only `AbstractAgent`'s own fields.
- **Decision 1, repeated messages:** a run whose newest user message has an ID the agent already sent, or read from the history, fails with `invalid_input`: it is a regeneration or a retry, which the server's linear conversation doesn't have. assistant-ui sends an edit as a new user message, which the agent can't tell from a new one, so the example renders no edit action and the docs say editing isn't available.
- **Decision 3, `loadHistory`:** it rejects with a plain `Error` whose message is the text to show (`error.history` for `400`, `error.conversationGone` for `404`), since decision 8 lists no error class for this package.
- **Decision 4, text after a tool call:** AG-UI's reducer appends a second `TEXT_MESSAGE_START` with the same ID to the earlier text, and assistant-ui keys text parts by message ID, so the later text showed before the card (checked with assistant-ui 0.1.15). Text after a tool call is a message of its own, `<messageId>:text-<n>`, which assistant-ui shows after the card. Citations don't end the text, and a `CUSTOM` event between two deltas of one message doesn't split it.
- **Decision 4, a late card:** a second `TOOL_CALL_RESULT` with the same `<callId>:result` replaces the first in `agent.messages`, and assistant-ui shows the card's data then. A later `null` or a second card never replaces a card's data, and a failed or declined call's result doesn't change.
- **Settled question 5, the fallback:** not added. assistant-ui 0.1.15 (`useAgUiInterrupts`, `useAgUiSubmitInterruptResponses`, `useAgUiSteerAway`) and CopilotKit 1.93.0 (`useInterrupt`) both answer the interrupt through `resume`.
- **Settled question 4, CopilotKit:** checked by reading `@copilotkit/react-core` and `@copilotkit/core` 1.93.0 and running `CopilotKitCore` in Node with a local agent. A local agent runs without CopilotKit's runtime through `selfManagedAgents` (which CopilotKit calls part of its Enterprise Intelligence tier, asking for a `publicLicenseKey` in production) or `agents__unsafe_dev_only`. `useInterrupt` approves and declines: CopilotKit adds a tool message of its own with the answer first, and refuses an answer past `expiresAt` without running. `connectAgent()` restores the thread and the interrupt. Tool calls render by name through its tool renderers, and `CUSTOM` events have no built-in rendering. Dynamic suggestions run a clone with a new `threadId` and CopilotKit's prompt as a user message, which the agent can't tell from a visitor's: it would start a new askdare conversation with it, so the docs say to keep them off and use askdare's reply options.
- **Decision 3, rxjs:** `@ag-ui/client` 1.0.5 pins `rxjs` 7.8.1 exactly, and its types don't check against an `Observable` from another copy. The agent's `.d.ts` types `run` and `connect` as `ReturnType<AbstractAgent['run']>`, so it names no `rxjs` type, and the runtime `Observable` comes from the `rxjs` peer. A fresh npm install of the packed add-on with `@ag-ui/client` got two copies, 7.8.2 for the peer and 7.8.1 under `@ag-ui/client`: a run worked, and `useAgUiRuntime({ agent })` type-checked. The docs ask apps to install the `rxjs` that `@ag-ui/client` pins, and pnpm resolves one copy in the workspace. CI's `ag-ui` job updates `@ag-ui/client` only.
- **Decision 2, the private package:** `askdare-client` gained `prepareUploads` with `UploadRefused` (i1's file checks) and `readFormReply` and `readHandoffReply` (i1's reading of `/forms` and `/handoff`). They follow i1's amendment of 2026-12-16: `data:` URLs are decoded, not fetched, and field errors are checked with `parseFormFieldErrors`. The AI SDK transport had its own copies until 2026-12-24, and uses these since. As in that amendment, `identify`, when it resolves to true, and `deleteConversation` end the agent's runs, with no further event, and its history loads, with an `AbortError`. Measured: 10,046 bytes gzipped with `@ag-ui/client` and `rxjs` external. The spike's 6.9 KB had no history mapping, uploads or methods.

## The API review of 0.9

Amended on 2026-12-24, before the first publish (decision 8):
- **The same names in both packages:** `AskdareForm`, a form under an answer (it was `AskdareFormData` in `@boldare/askdare-ai-sdk`), and the results of the public methods, `AskdareFormResult` for `submitForm` and `AskdareHandoffResult` for `handoff`. Both packages now export all three; before, an app could name none of them.
- **The errors stay different, on purpose.** `@boldare/askdare-ai-sdk` has the class `AskdareError`, since `useChat`'s `error` is the very error the stream failed with, and its `loadHistory` rejects with it too. `@boldare/askdare-ag-ui` has no error class: a failed run is a `RUN_ERROR` event with `code` and `metadata.askdare`, and `loadHistory` rejects with a plain `Error` whose message is the text to show.

## The security review of 0.9

Amended on 2026-12-24, before the first publish:
- **`identify` when its session request fails** (both packages): it resolves to true and ends what is under way, since nobody can say yet whose conversation it is. Before, it resolved to false, so an app kept the previous visitor's messages on the screen and their answer went on. The cost: a failed renewal of the same visitor's token clears the view too, until the app loads the history again. The next message, run or history load opens that session first, so it goes out as the person who is there now, or fails with the reason.
- **A message that never went out fails** in `@boldare/askdare-ai-sdk` too. Its stream closed with nothing in it, which read as sent.
- **`pendingInterrupts`** (`@boldare/askdare-ag-ui`) is emptied, on the agent and its clones, when the conversation is gone. It still held the previous visitor's approval card with its summary.
- **A new thread ends what the previous one had under way.** The end of the old answer stored the old conversation's token again, so the new thread's next message went to it.
