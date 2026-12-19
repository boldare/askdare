# ADR-0048: Agents as visitors: the bot as an MCP server, and WebMCP from the loader

- **Status:** Proposed. Written on 2026-12-14 at the maintainer's request, ahead of 0.15 ("every surface"), whose first three items it covers. Waits on spike s14 (see "Order of work") and the maintainer's answers to "Open questions".
- **Date:** 2026-12-14
- **Related:** [ADR-0004](0004-threat-model.md) (the client never chooses tools, indexes or identifiers; same-origin writes; limits and budgets), [ADR-0006](0006-support-matrix-and-versioning.md) (public surface), [ADR-0019](0019-compliance-and-guardrails.md) (the AI notice), [ADR-0023](0023-human-check-and-react-budget.md) (the human check runs at session creation), [ADR-0025](0025-knowledge-index.md) (`search_knowledge`, stable source IDs), [ADR-0031](0031-forms-and-leads.md) (forms from a closed set of fields, `onLead`, no stored values), [ADR-0033](0033-greeting-and-loader-budget.md) (the loader's 5,632 B budget), [ADR-0038](0038-tools.md) (askdare as an MCP client, approving a call, remote call limits), [ADR-0043](0043-ai-sdk-and-ag-ui-adapters.md) (0.15's first part, already built in 0.9).
- **Amends, once accepted:** ADR-0031 (a new `source.kind` in the lead report), ADR-0038 (approval through the agent's host, beside the chat card).

## Context

### Who visits a site now

A growing share of the questions a bot answers today will reach the business through an assistant instead: a person asks ChatGPT, Claude, Perplexity or a browser agent "does this salon do massages on Saturdays, and can you book me in?", and the assistant visits the site on their behalf. It meets askdare as a button that opens an iframe. It can't use the chat, so it reads the host page's HTML and guesses, or moves on to a competitor whose site is easier to read.

Everything that would answer it well is already in the bot: the knowledge base the operator curates (ADR-0025), with a title and a public URL for every passage; the forms that turn a question into a lead (ADR-0031); the tools that look up an order or a slot (ADR-0038). Only people can reach them.

### What the roadmap already says

0.15, "every surface: one bot definition with one policy everywhere", lists:
- the bot as an MCP server, over stateless Streamable HTTP, offering knowledge search and allowlisted actions under the same budgets, approvals and audit (never the chat endpoint itself);
- MCP Apps: the widget as a `ui://` host, and `toolRenderers` that also render in ChatGPT and Claude;
- WebMCP from the loader, behind a flag;
- analytics and limits for agent traffic, apart from people's.

It also lists "llms.txt and NLWeb as features" under "Considered and not planned", and an A2A Agent Card after 1.0. This ADR decides the first, third and fourth items and how they fit what askdare already guarantees, and turns the NLWeb line into a deferral with a fixed shape (decision 10). MCP Apps get their own ADR: they change the widget, not the server.

### What the ecosystem offers (checked 2026-12-14; s14 checks again against the specifications)

- **MCP** (the specification the official TypeScript SDK 2.x implements): Streamable HTTP can run statelessly, one JSON-RPC request per HTTP request with no session ID kept by the server. Tools carry annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) that hosts use to decide what to confirm with the person, and may return `structuredContent` against an `outputSchema`. **Elicitation** lets a server ask the host's user for input or confirmation in the middle of a call; a client declares whether it supports it. A discovery document for servers ("server cards") has been proposed but isn't final. `@modelcontextprotocol/server` 2.4.0 is already pinned in this repository, as a dev dependency of `@boldare/askdare-mcp`'s tests.
- **WebMCP:** a draft from the W3C Web Machine Learning community group that lets a page register tools for an agent running in the browser. Only Chrome implements it; secondary sources disagree on the version, and say the API moved from `navigator.modelContext` to `document.modelContext` during 2026. Firefox and Safari have published no plans. A polyfill exists.
- **Hosts:** ChatGPT and Claude connect remote MCP servers by URL, and both run directories of them. Which of them support elicitation today is one of s14's checks.
- **NLWeb:** Microsoft's open project, announced in May 2025: a `/ask` route that takes a natural-language question and answers with a list of Schema.org items, and an MCP endpoint beside it in every instance. There is no versioned specification. Secondary sources say the reference implementation has had no substantive change since mid-2026, that announced adopters mostly don't answer on `/ask`, and that no major assistant has said it calls it. Cloudflare's AI Search offers an NLWeb worker in preview.

### The constraints askdare brings

- The client never chooses tools, indexes or identifiers (ADR-0004). An MCP client is a client.
- The human check (ADR-0023) runs when a session starts, in a browser. An agent calling from a server can't pass it, so agent traffic needs controls of its own.
- Forms only come from a closed set of fields, and askdare stores no form values (ADR-0031).
- A call that writes needs a person's approval in the chat (ADR-0038).
- The loader may take 5,632 B gzipped, and raising that needs an ADR (ADR-0033).
- Writes from browsers are same-origin only: no CORS is granted (ADR-0004, `assertSameOrigin`).

## Decision

### 1. An agent gets a surface of its own, never the chat endpoint

**Agents reach a bot through one MCP server per bot, built from the same definition, and through WebMCP tools in the page that call that same server.** The chat endpoints (`/session`, `/messages` and the rest) stay for people.

- **No model turn on askdare's side for an agent.** The agent has its own model. What it lacks is the business's facts and a way to act. A second model in between would spend the bot's budget on every agent question, add a second layer that can be wrong, and need a conversation, a session and the human check for a caller that is a program.
- **One machine interface.** No NLWeb `/ask` route and no A2A card in this decision: an MCP server already answers both use cases for the hosts that matter. Either can be added later as a thin translation of the same tools. For `/ask`, decision 10 fixes that translation now and names the signals that bring it in.

### 2. The MCP route lives in the add-on, mounted by the handler

- **Where:** `@boldare/askdare-mcp` gains a second entry, `@boldare/askdare-mcp/server`, which exports `mcpServer(options?)`. `@modelcontextprotocol/server` moves from a dev dependency to a dependency of that entry, pinned and reviewed like the client. Core gains no dependency.
- **Mounting:** `createChatHandler({ agents: mcpServer() })` routes `POST <basePath>/mcp/<botId>` to it, the way it routes `/admin` to the console and `/eval` to the eval route today. `GET` and `DELETE` on that path answer `405`, as a stateless server does. `server/handler.ts` is a hot file, and the change there is this one branch.
- **Per bot, off by default:** a bot is served only when its definition says so:

  ```ts
  defineBot({
    id: 'salon',
    agents: {
      description: 'Salon Safona, a wellness centre in Katowice: treatments, prices, opening hours and booking requests.',
      tools: ['find_slots'],         // the bot's own tools offered to agents, by name; none by default
      forms: ['booking_request'],    // the bot's forms offered to agents, by name; none by default
    },
    // …
  });
  ```

  `description` (at most 500 characters, plain text) becomes the server's `instructions` and the first thing a host shows. A bot without `agents` answers `404` on its MCP path.
- **Stateless Streamable HTTP, JSON answers only.** No server-sent events, no `Mcp-Session-Id`, nothing kept between requests. It suits serverless hosts and needs no store.
- **The server declares tools only.** No resources, no prompts, no sampling, no completions. It uses elicitation as a client capability when the host offers it (decisions 4 and 5).

### 3. Knowledge search: `search_knowledge`, retrieval only

- **One read-only tool** (`readOnlyHint: true`, `openWorldHint: false`) with the chat's own name and one `query` argument, at most 1,000 characters, as in ADR-0025.
- **What it returns:** up to `maxResults` passages (the bot's `knowledge.maxResults`), each `{ sourceId, title, url?, section?, text }`, as `structuredContent` against a published `outputSchema` and, for hosts that read only text, the same passages as plain text with their URLs. The output is capped at 16,000 characters, the cap of every remote call in ADR-0038. The lowest-ranked passages that don't fit are left out, as `search_knowledge` does in the chat.
- **The URL is the citation.** A passage without a URL in the index is returned without one. An agent that cites the business's own page is the point of the feature, so the docs ask operators to give every document a public URL.
- **On the own index** (`knowledge: { index }`): `index.search(query, { maxResults })`, one embedding per query.
- **On an OpenAI vector store** (`knowledge: { vectorStoreId }`): OpenAI's vector store search endpoint, from `src/openai/` as the rules require. s14 checks the endpoint, its parameters and its price in `openaiDeveloperDocs` first. If it doesn't fit, the tool exists only on the own index, and the docs say so.
- **No AI mark:** passages are the operator's own text, not generated content, so the machine-readable mark of 0.9's x5 (ADR-0045) doesn't apply. Nothing here is a model's answer.

### 4. Forms as tools: a lead, never a stored value

- **One tool per form named in `agents.forms`:** `submit_<form>`, its input schema built from the form's closed set of fields, with the same limits (`text` at most 200 characters and so on), and its description the form's `description`. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.
- **Validation is ADR-0031's, unchanged:** the same Zod schema, normalization and error keys. A `400` names the invalid fields, never their values.
- **Where it goes:** `onLead`, with `source: { kind: 'agent', client }`. `client` is the name and version the MCP client gave in `initialize`, cut to 64 characters: a hint, not an identity. There is no conversation, so `conversationId` and `visitor` are absent. As in the chat, askdare stores no values, and a bot that offers a form to agents needs `onLead`, or the handler refuses to start.
- **Consent belongs to a person.** A form with a `consent` field is listed only for a client that supports elicitation. The server then asks the person through the host, with the field's label word for word and its privacy link, and submits only on an explicit yes. Without elicitation, the tool isn't listed, and an agent can't tick a box on someone's behalf.
- **The receiver is told what it got:** the docs say a lead from an agent carries details an agent typed, so the business confirms them with the person before acting. askdare checks the shape of a lead, not whether it is true.

### 5. The bot's own tools, allowlisted by name

- **Only tools named in `agents.tools`** are offered, with their name, description and input schema as the model sees them in the chat. A name that isn't one of the bot's tools fails startup. MCP tools the bot itself consumes from other servers (ADR-0038) can't be named: askdare doesn't relay one remote server to another.
- **Read-only tools run directly.** A tool without `approval` is annotated `readOnlyHint: true` only if its definition says `readOnly: true` (a new optional field of `defineTool`). Otherwise it is annotated as writing, and hosts confirm it with their own UI.
- **Tools with `approval` need a person, through elicitation.** The server builds the tool's one-sentence `approval.summary` from the validated arguments, as in the chat, and asks the host's user to approve it. It runs the tool only on a yes. A client without elicitation doesn't see approval tools at all. That keeps ADR-0038's rule: nothing that writes runs without a person seeing what it does.
- **The tool context has no identity.** `context.identity` is absent for agent calls in this decision, so a tool that acts for a signed-in user can't be offered. Actions bound to a signed-in user are 0.14's, and an agent signing in (MCP's OAuth flow) gets its own ADR after that.
- **Results:** the tool's output as text and, when it is JSON, as `structuredContent`, under the same 16,000-character cap. An error is askdare's fixed failure text, as in the chat, never the tool's own message.

### 6. Limits and reports for agent traffic, apart from people's

- **No human check:** the MCP route never asks for Turnstile. These controls stand in for it, counted in the existing rate-limit store (memory or Upstash), keyed apart from visitors so agents can't use up the people's budget or the reverse:

  ```ts
  agents: {
    limits: {
      callsPerIpPerMinute: 20,       // every tool call
      searchesPerBotPerDay: 2_000,
      submissionsPerIpPerDay: 5,     // forms and approved tools together
      submissionsPerBotPerDay: 100,
    },
  }
  ```

  The defaults are the values above, and s14 checks them against what a real host sends in one conversation. A call counts when it starts. A day that runs out is reported once to `onError`, without IPs, as for other budgets. `limits.requireSharedStore` applies to these counters too.
- **The kill switch** that stops the chat (`ASKDARE_DISABLED`) also stops the MCP route, and `ASKDARE_AGENTS_DISABLED` stops only the route.
- **Client IPs** come from `getClientIp` with the handler's `trustProxy`, as for the chat. A host calls from its own servers, so many people share one IP. That is why the per-IP limits are counts of calls rather than tokens, and why the per-bot day caps sit above them.
- **No CORS.** The route is for servers. A browser's cross-site `POST` is still refused by `assertSameOrigin`, and WebMCP reaches the route from the app's own origin (decision 7).
- **Reports, never content:** `createChatHandler({ onAgentCall })` gets `{ bot, tool, client, outcome, durationMs, kind: 'search' | 'form' | 'tool' }` after each call. There are no queries, arguments, values or IPs, as for every askdare hook. That covers 0.15's "analytics for agent traffic". The admin store's counts by source are left to their own task.

### 7. WebMCP from the loader, behind a flag

**An agent running in the visitor's browser gets the same tools, served by the same route, through the widget's own origin.**

- **Off unless the bot sets `agents: { webmcp: true }`.** Even then the loader adds only a feature check for `document.modelContext` and `navigator.modelContext`. Only when one exists does it load `agents.js` from the app, a script of its own outside the 5,632 B budget. s14 measures the check, and if it doesn't fit under the budget, this decision waits for an ADR on the budget as ADR-0033 requires.
- **The tools it registers** are the ones the MCP server lists for that bot, with the same names, descriptions and schemas, fetched from the app's public configuration.
- **How a call runs:** `agents.js` sends it over the loader's existing port to the widget's iframe, creating the iframe hidden when the chat hasn't been opened yet. The iframe, on the app's origin, posts it to `<basePath>/mcp/<botId>` same-origin. No CORS is added, and the route's limits apply as to any agent.
- **The person is right there, so the widget asks them.** A form or an approval tool called through WebMCP opens the widget with the form filled in with the agent's values, or with the approval card. The person sends or approves it, as in the chat. Elicitation isn't needed here.
- **Experimental under ADR-0006** until a browser ships the API in a stable release: the flag and `agents.js` may change in a minor, and the docs say so. The API's own rename this year is the reason.

### 8. Discovery, for now, is the operator's

How an agent learns that a site has an MCP server isn't settled in the ecosystem. askdare serves no discovery document in this decision and adds nothing to the host page's `<head>`, which the loader doesn't own. Instead:
- the docs show the operator how to list the server in the hosts' directories and the MCP Registry, and how to name its URL on their site;
- `askdare doctor` prints the bot's MCP URL;
- a follow-up decision adds a discovery document once MCP's server cards are final.

### 9. Public surface (added to ADR-0006 when accepted)

- **Core:** `agents` in `defineBot`, with `description`, `tools`, `forms`, `limits` and `webmcp`; `readOnly` in `defineTool`; `agents` and `onAgentCall` in `createChatHandler`, with the `ChatAgentCallReport` type; `'agent'` as a `source.kind` of `ChatLeadReport`, with `client`; the `ASKDARE_AGENTS_DISABLED` variable.
- **`@boldare/askdare-mcp/server`:** `mcpServer` and `McpServerOptions`. The options are empty in this decision and exist so a later one can add some without breaking the API.
- **Experimental:** `agents.webmcp` and `agents.js`.

### 10. NLWeb `/ask`: not now, with its shape fixed and the signals to revisit

**No `/ask` route in this decision. Its shape is settled here, so adding it later is a small task, not a new design.**

- **Why not now:** NLWeb has no versioned specification and little movement (see "Context"), and none of the hosts this ADR is for is known to call a site's `/ask`. Every NLWeb instance also serves MCP, so a client built for NLWeb can already reach decision 2's route. A public route is a promise under ADR-0006, and a promise to a protocol without a specification is one askdare couldn't keep.
- **The shape, when it comes:** `POST <basePath>/ask/<botId>`, behind the same `agents` opt-in and a flag of its own (`agents.nlweb: true`), in `@boldare/askdare-mcp/server` beside the MCP route. It is served by `search_knowledge` alone: the same `query` limit, `searchesPerBotPerDay`, kill switches and `onAgentCall` with `kind: 'search'`. The answer is the passages as NLWeb's list of results, each with its title and URL. No model turn (decision 1), so NLWeb's modes that need one, such as a generated answer or a summary, aren't offered. Forms and tools stay on MCP. No CORS, as for MCP.
- **Signals to revisit, any one is enough:** a major assistant or browser agent documents that it calls `/ask`; NLWeb publishes a versioned specification or moves to a neutral standards body; an askdare user asks for it in an issue, naming the client that needs it. Then a short ADR amends this decision, starting with the specification's result format, and the work is one task: the route and the translation of results.
- **Until then,** a site that wants an NLWeb endpoint can run NLWeb itself next to askdare, from the same documents its knowledge base is synced from.

## Consequences

- **A business's facts reach the assistants people now ask,** from the operator's own documents, with links to its own pages, and its forms take requests from people who never opened the site. The same definition and the same limits cover people and agents.
- **No new model spend for agent traffic.** A search is an embedding or a vector store search. A form or a tool is one call. Budgets for agents count calls, not tokens.
- **What a person approves stays with a person:** consent and approval go through elicitation, or through the widget in the browser. Hosts without elicitation see only the read-only tools and forms without consent. That is a smaller surface on purpose.
- **Leads may now come from agents.** The data is valid, but whether it is true is the business's to confirm. The docs say so, and the lead report says where it came from.
- **A new kind of public, anonymous caller without a human check.** It is bounded by call limits and day caps, kept apart from people's, plus the kill switches. The threat model gains a section on it when this is accepted.
- **One more dependency in production** (`@modelcontextprotocol/server`) and one more specification to follow. It stays in the add-on, pinned, and core is unaffected.
- **WebMCP may change under us.** That is why it is experimental, behind a flag, and outside the loader's budget except for its check.
- **`server/handler.ts` and `bot/define-bot.ts` change,** both hot files. The 0.15 plan orders the tasks around them.

## Alternatives considered

- **An `ask` tool that runs a chat turn and returns the bot's answer.** It is the simplest to explain, and the agent would get the bot's tone and instructions. But it spends the bot's tokens on every agent question, stacks two models that can each be wrong, needs a conversation and a session per caller, and makes the bot a free model proxy, which 0.11's scope controls exist to prevent. The roadmap says "never the chat endpoint itself". It stays possible later as an opt-in tool with its own budget.
- **An NLWeb `/ask` route and a `rel="nlweb"` link, now.** It costs little once `search_knowledge` is served to agents, and some readiness checkers score it. But few clients call it, the protocol has no versioned specification to promise against, and its useful part, natural-language questions over the site's content, is `search_knowledge` over MCP. Deferred with a fixed shape in decision 10 rather than refused.
- **The MCP server in core.** It is simpler to wire, but core would gain a dependency that changes with each specification revision, for a feature most bots won't turn on. The add-on already speaks MCP as a client, so the server entry sits beside it.
- **A stateful server with sessions and server-sent events.** Nothing here streams or needs memory between calls. A session store would be one more thing to run, and serverless hosts would lose it between instances.
- **CORS on the route for WebMCP, called straight from the host page.** It is fewer moving parts, but it breaks ADR-0004's same-origin rule for every bot that turns WebMCP on, and the iframe already gives a same-origin path.
- **Approval by tool annotation alone, without elicitation.** The host decides whether to show its own confirmation, and askdare can't know it did. That is too weak for tools that write and for consent.
- **The host page's `<head>` as a place for discovery tags.** The loader doesn't own the page, and adding tags there would cost bytes in every page load for a convention no host relies on yet.

## Order of work (0.15, one task each)

- **s14, spike** (throwaway, `spikes/s14-agents`, never merged): the MCP specification revision the SDK implements, stateless mode in `@modelcontextprotocol/server` 2.4.0, and elicitation in today's ChatGPT and Claude, all live; OpenAI's vector store search endpoint, its parameters and price, through `openaiDeveloperDocs`; WebMCP's API name and behavior in the current stable and Canary Chrome; the loader's feature check in bytes; the limits against one real host conversation. Its `FINDINGS.md` amends or confirms decisions 2 to 7.
- **g1:** `agents` in `defineBot` and the mounted route, with `search_knowledge` on the own index; conformance tests with the official MCP client already in the repository.
- **g2:** `search_knowledge` on the vector store path, if s14 confirms it.
- **g3:** forms as tools and consent through elicitation; the `onLead` source.
- **g4:** allowlisted tools, `readOnly`, approval through elicitation.
- **g5:** limits, kill switches, `onAgentCall` and `doctor`'s `agents.mcp` check (the URL, the tools as an agent lists them, the store).
- **g6:** WebMCP: the loader's check, `agents.js`, the iframe bridge, the widget opening a filled form or an approval card.
- **g7, docs and the site:** a guide and a recipe, the threat model's new section, and the site's docs bot as the first public askdare MCP server, so askdare's own docs can be searched from any assistant.

## Open questions

Each has a recommendation; the maintainer settles them before this is accepted.

1. **Package.** Recommended: `@boldare/askdare-mcp/server`, one package for MCP in both directions. Alternative: a new `@boldare/askdare-agents`, which would later also take MCP Apps and other agent protocols.
2. **Default visibility of a bot's tools.** Recommended: none, named one by one in `agents.tools`. Alternative: every read-only tool by default, which saves configuration but offers more than an operator may have meant.
3. **Forms with consent on hosts without elicitation.** Recommended: not listed. Alternative: listed with consent marked "stated by the agent" in the lead, which reaches more hosts and puts the consent on weaker ground.
4. **Who may call the route.** Recommended: anyone, like the widget, bounded by the limits. Alternative: an optional `agents.auth(request)` for private bots, with a bearer token the operator issues.
5. **Vector store search.** Recommended: built if s14 confirms the endpoint and its price, with its own per-bot day cap. Alternative: the own index only, which keeps the OpenAI surface smaller and pushes sites to own their data.
6. **The site's docs bot as a public MCP server in 0.15.** Recommended: yes, as g7, with its own limits and kill switch. It is the demo, and askdare's docs then reach the assistants developers ask.
