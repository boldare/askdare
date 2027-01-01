# Architecture Decision Records

Short records of decisions that are expensive to reverse. One decision per file, numbered, never renumbered. To change a decision, add a new ADR that supersedes the old one, and update the old one's status.

| ADR | Title | Status |
|---|---|---|
| [0001](0001-shape-and-packaging.md) | Product shape and packaging | Accepted |
| [0002](0002-openai-only-no-leaked-types.md) | OpenAI only, official SDK, no leaked types | Accepted (extended by ADR-0026) |
| [0003](0003-conversation-state.md) | Conversation state without a database | Accepted (spike S1; extended by ADR-0024) |
| [0004](0004-threat-model.md) | Threat model for a public, anonymous chatbot | Accepted |
| [0005](0005-embedding-model.md) | Embedding model (loader + iframe served by the route handler) | Accepted for 0.1 (storage rule and loader budget amended by ADR-0033) |
| [0006](0006-support-matrix-and-versioning.md) | Support matrix and versioning policy | Accepted (0.6 surface added 2026-11-25, 0.7 surface 2026-11-27, 0.8 surface 2026-11-30, 0.9 surface 2026-12-24; size budgets superseded by ADR-0049) |
| [0007](0007-tooling.md) | Tooling | Accepted |
| [0008](0008-ui-customization-and-themes.md) | UI customization layers and built-in themes | Accepted |
| [0009](0009-visitor-identity.md) | Visitor identity with identify() | Accepted |
| [0010](0010-docs-website.md) | Docs website rendered from docs/*.md | Accepted |
| [0011](0011-react-api-and-inline-chat.md) | Headless React API and the chat inside a page | Accepted |
| [0012](0012-server-hooks-and-telemetry.md) | Server hooks for usage and feedback, and an OpenTelemetry add-on | Accepted (amended for `onTranscript`) |
| [0013](0013-browser-events.md) | Chat events in the browser, metadata only | Accepted (two greeting events added by ADR-0033) |
| [0014](0014-runtime-language.md) | Changing the chat's language at runtime | Accepted |
| [0015](0015-reply-options.md) | Reply options and tool UI payloads | Accepted |
| [0016](0016-admin.md) | Admin: a console first, then an add-on with storage | Accepted (`onTranscript` in 0.6; extended by ADR-0032 in 0.7) |
| [0017](0017-tool-renderers.md) | Tool results as React components (`toolRenderers`) | Accepted (the rule that an addition makes room first superseded by ADR-0049) |
| [0018](0018-embed-path.md) | Your own page inside the widget's iframe (`embedPath`) | Accepted |
| [0019](0019-compliance-and-guardrails.md) | Compliance by default, guardrails and bot protection | Accepted |
| [0020](0020-public-api-cleanup-0-5.md) | Public API clean-up for 0.5 | Accepted (point 4 superseded by ADR-0021) |
| [0021](0021-zod-stays-a-required-peer.md) | Zod stays a required peer | Accepted |
| [0022](0022-guardrails-implementation.md) | How guardrails check messages and stream answers | Accepted |
| [0023](0023-human-check-and-react-budget.md) | The human check as built, and a 33 KB budget for the React entry | Accepted (budget superseded by ADR-0028) |
| [0024](0024-conversation-store.md) | Conversations stored outside OpenAI: the `ConversationStore` port | Accepted (spike S7, tasks 1, 2, a2, 3a, e1) |
| [0025](0025-knowledge-index.md) | Retrieval we own: the `KnowledgeIndex` port and the `search_knowledge` tool | Accepted (spike S8, rerun in k2) |
| [0026](0026-provider-path.md) | The provider path: one turn loop, provider profiles, then native adapters | Accepted (spikes S6a, S6b; 0.6 part built) |
| [0027](0027-stream-resume.md) | Resuming an answer after a dropped connection | Accepted (spike S7, r1 to r3b; checked on Vercel) |
| [0028](0028-react-budget-34-kb.md) | A 34 KB budget for the React entry, for Markdown fixes | Accepted (decision 3, room first, superseded by ADR-0049) |
| [0029](0029-compaction-for-item-stores.md) | Compaction for conversations in our own store | Accepted (spike S9, task 4) |
| [0030](0030-handoff.md) | Handoff to a human | Accepted (tasks p1, c1 to c4; amended as built) |
| [0031](0031-forms-and-leads.md) | Forms in the chat and leads | Accepted (tasks p3, c1 to c4; amended as built) |
| [0032](0032-admin-store.md) | The admin console and the `AdminStore` port | Accepted (tasks p2, a1 to a3, c5; amended as built; roles and bot scope added by ADR-0034) |
| [0033](0033-greeting-and-loader-budget.md) | A proactive greeting and an unread badge in the loader, and its budget | Accepted (spike S10, tasks l1 and l2; amended as built) |
| [0034](0034-console-roles.md) | Roles and a bot scope in the admin console | Accepted (task 0.8-x1; built in 0.8 by a1, a2, e1 and q4; amended as built) |
| [0035](0035-eval.md) | `askdare eval`: regression tests for a bot's answers | Accepted (task 0.8-x2, spike s11; built in 0.8 by q1 to q4, v4 and the eval cost task; amended as built; `--version` from ADR-0039) |
| [0036](0036-model-settings.md) | Model settings: reasoning effort and verbosity | Accepted (task 0.8-x3; built in 0.8 by m1; amended as built) |
| [0037](0037-file-store.md) | Attachments in your own storage: the `FileStore` port and `@boldare/askdare-s3` | Accepted (task 0.8-x4; built in 0.8 by f1 to f3; amended as built) |
| [0038](0038-tools.md) | More tools: remote MCP, `httpTool`, web search, and approving a call | Accepted (task 0.8-x5; built in 0.8 by t1 to t4; amended as built and by z1) |
| [0039](0039-prompt-versions.md) | Prompt versions and A/B tests in `defineBot` | Accepted (task 0.8-x6; built in 0.8 by v1 to v4; amended as built) |
| [0040](0040-studio.md) | Bots managed in a database: `@boldare/askdare-studio` | Accepted (spike s12; not built) |
| [0041](0041-runtime-themes.md) | Themes switched at runtime | Accepted (task 0.9-x1; built in 0.9 by r1a to r1c and r2; amended as built) |
| [0042](0042-provider-profiles.md) | Provider profiles in the public API: `openRouter()`, and what a provider must pass to be listed | Accepted (task 0.9-x2, spike S6b; built in 0.9 by o1) |
| [0043](0043-ai-sdk-and-ag-ui-adapters.md) | AI SDK UI and AG-UI on askdare's backend: adapters in the browser | Accepted (task 0.9-x3, spike s13; built in 0.9 by i1 and i2; amended as built and by z1) |
| [0044](0044-live-chat.md) | Live chat after a handoff, and the vendor adapters | Accepted (task 0.9-x4; built in 0.9 by h1 to h5; amended as built and by z1; decision 7's budget amended by ADR-0049) |
| [0045](0045-ai-transparency.md) | AI Act Article 50: answers marked as AI-generated, and an honest "I'm an AI" | Accepted (task 0.9-x5; built in 0.9 by t1; amended as built) |
| [0046](0046-studio-clients.md) | Clients in the studio: one installation for an agency's clients | Accepted (studio track, before studio 0.2) |
| [0047](0047-native-adapters-and-state.md) | Claude directly from Anthropic, a provider and key per bot, and where conversation state lives | Accepted (amended 2026-12-25 after spike S15) |
| [0048](0048-agents-as-visitors.md) | Agents as visitors: the bot as an MCP server, and WebMCP from the loader | Proposed (for 0.15; waits on spike s14) |
| [0049](0049-size-budgets.md) | Size budgets with headroom, and a hard budget for the loader | Accepted |
| [0050](0050-consent-settings.md) | Consent before the chat, and chat events that wait for consent to analytics | Accepted (for 0.11) |
| [0051](0051-migrate-conversations.md) | Moving conversations from OpenAI into your own store | Accepted (for 0.10) |
| [0052](0052-commitments-guard.md) | A commitments guard for promises about prices, refunds and rules | Accepted (for 0.11) |
| [0053](0053-scope-and-abuse.md) | Scope and abuse: a topic scope, a token cap per conversation, anomaly reports and a bound session | Accepted (for 0.11) |
| [0054](0054-slack-thread-per-conversation.md) | A Slack thread for every conversation, and taking a chat over by writing in it | Accepted (not built; a live check in Slack comes first) |
| [0055](0055-live-chat-from-the-console.md) | Live chat answered from the admin console | Accepted (for 0.10) |
| [0056](0056-when-nobody-is-available.md) | What the chat does while nobody is available | Accepted (for 0.10), decisions 1 to 3 built on the server (0.10-u1) and in the chat (0.10-u2), decision 4 built (0.10-u3) |
| [0057](0057-live-chat-settings-in-the-console.md) | Where a bot's live chats are answered, and its settings in the console | Accepted (for 0.10), decision 1 built (0.10-r1), decisions 2 to 4 built on the server (0.10-r2) and in the console (0.10-r3) |
| [0058](0058-message-times.md) | Times on messages | Accepted (for 0.10), built: the console with admin.console.times (0.10-r4), the visitor's chat with widget.times (0.10-r5) |

## Template

```markdown
# ADR-NNNN: Title

- **Status:** Proposed | Accepted | Superseded by ADR-XXXX
- **Date:** YYYY-MM-DD

## Context
What forces are at play and why a decision is needed now.

## Decision
What we will do, stated plainly.

## Consequences
What becomes easier, what becomes harder, and what we accept.

## Alternatives considered
The other options and why we didn't pick them.
```
