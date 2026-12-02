---
"@boldare/askdare": minor
---

Hooks for tools defined outside the app's code, which `@boldare/askdare-mcp` uses for an MCP server's tools (ADR-0038, decision 1). A `defineTool` may take `load(context)`, which runs before each turn and returns the definition the model sees in it (`LoadedTool`: a description, the arguments' JSON Schema, whether it fits strict mode, and the Zod schema that checks the arguments); a tool that loads none, fails or takes over 6 s sits the turn out. It may also take `diagnose(signal)`, whose `ToolCheck`s `askdare doctor` shows once per function, however many tools share it. A tool with `kind: 'mcp'` has its results wrapped as untrusted whatever `toolResults` says, and the rule for wrapped results joins the instructions. `LoadedTool`, `ToolCheck` and `ToolLoadContext` are exported from `@boldare/askdare`.
