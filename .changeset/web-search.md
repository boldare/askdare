---
"@boldare/askdare": minor
---

Web search, off by default, as a fallback after the documents (ADR-0038, decision 3).

- **`webSearch` in `defineBot`** turns on OpenAI's hosted `web_search` tool: `when` (`'fallback'`, the default, or `'always'`), `allowedDomains`, `contextSize`, `liveAccess`, `country` and `limits` (`perTurn` 2, `perVisitorPerDay` 10, `perBotPerDay` 200). New types `WebSearchConfig` and `WebSearchLimits`. Without it a bot never searches the web.
- **`fallback`** is enforced on bots with their own index: `web_search` is allowed only on the steps after a `search_knowledge` call of the turn returned no passages, with the tool list unchanged on every step, so the prompt cache holds. On vector-store bots it is a rule in the instructions. Without `knowledge`, `defineBot` refuses it.
- **Citations** of web pages show in the answer's source list as links, through the same http(s) check as documents; searches show as `tool.status` events named `web_search`, and the queries never reach the browser. No protocol change.
- **Cost:** 8,000 input tokens per allowed search are reserved before a turn and settled on real usage; `max_tool_calls` bounds each response; the daily counters take the tool out until midnight UTC when they run out. `ChatUsageReport` gets `webSearchCalls`, the searches OpenAI billed, and its `tools` list each search with `kind: 'web_search'`, never its query.
- **`web_search`** is a reserved tool name. `askdare doctor` fails a bot with `webSearch` on OpenAI's regional endpoints without hosted tools (Australia, India, Japan, the UAE).

See [Knowledge base](https://askdare.vercel.app/docs/knowledge-base#web-search-as-a-fallback).
