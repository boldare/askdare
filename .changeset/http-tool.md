---
"@boldare/askdare": minor
---

`httpTool` calls one endpoint of your own API as a tool, in a few lines: `httpTool({ name, description, input, url: 'https://shop.example.com/api/orders/{orderId}', headers, response })`. The URL is a template fixed at startup; the model only fills its placeholders with validated values, each encoded so it stays in its path segment (a value with `/`, `\`, `%`, or `.` or `..` alone, fails the call), so it can't send the request to another host, port or path. Redirects aren't followed, headers come only from your server's `headers(context)`, and only a `2xx` JSON answer counts: the body is read up to `maxResponseBytes` (64 KB by default) and shaped by `response` before the model sees it, and any other answer reaches the model as its status code alone. A method other than `GET` needs `approval`: the visitor's approval with `{ summary }`, or `false` to run without it (see the approval changeset). See "Calling your own API with `httpTool`" in the tools docs.

Remote calls (`httpTool` and MCP tools) have limits: `limits.remoteCalls: { perTurn: 5, perBotPerDay: 1_000, perVisitorPerDay: 100 }` (the defaults), named as `webSearch.limits` are, counted in your rate-limit store as each call starts. Past a limit the call fails and the model answers without it; when a bot's daily count runs out, `onError` hears it once a day. A `defineTool` that calls another server itself can say `kind: 'http'` to count the same way.

Each tool call in `onUsage`'s `tools` now has `kind` (`function`, `http`, `mcp` or `web_search`) and, for `http`, the server's `status` code. Code that builds a `ChatToolCallReport` itself, such as a test fixture, needs `kind`.
