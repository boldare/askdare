---
"@boldare/askdare-otel": minor
---

Each `execute_tool` span's `gen_ai.tool.type` now follows the tool call's `kind`: `function` for a `defineTool`, `extension` for an `httpTool` or an MCP tool, `datastore` for web search. Until now every tool was `function`. The new `askdare.tool.kind` attribute keeps askdare's own kind (`function`, `http`, `mcp` or `web_search`), and an `httpTool` call that got an answer adds `http.response.status_code`. Spans still never carry URLs, headers, arguments or results.
