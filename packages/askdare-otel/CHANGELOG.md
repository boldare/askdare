# @boldare/askdare-otel

## 0.4.0

### Minor Changes

- 8aa29ad: Needs `@boldare/askdare` 0.10: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.9 doesn't get it from its `^` range.

### Patch Changes

- Updated dependencies [6fd5c0e]
- Updated dependencies [4772544]
- Updated dependencies [7b7207f]
- Updated dependencies [020cdc3]
- Updated dependencies [8fc1138]
- Updated dependencies [480e07e]
- Updated dependencies [3d5ec90]
- Updated dependencies [5d81d63]
- Updated dependencies [9a8c2a5]
- Updated dependencies [269ee4f]
- Updated dependencies [6abca99]
- Updated dependencies [6d69c26]
- Updated dependencies [69203ec]
- Updated dependencies [9ca1f1d]
- Updated dependencies [6c60ba8]
- Updated dependencies [9fb7455]
- Updated dependencies [a94c799]
- Updated dependencies [d8f32c1]
- Updated dependencies [33ba7e3]
- Updated dependencies [4d63448]
- Updated dependencies [d195059]
- Updated dependencies [2e9c49c]
- Updated dependencies [bf83ccf]
- Updated dependencies [e87a8fa]
- Updated dependencies [b924284]
- Updated dependencies [14e8bce]
- Updated dependencies [b8649a3]
- Updated dependencies [115c91d]
- Updated dependencies [4327897]
- Updated dependencies [54ffc92]
- Updated dependencies [b600f45]
- Updated dependencies [71eb8de]
- Updated dependencies [984fb01]
  - @boldare/askdare@0.10.0

## 0.3.0

### Minor Changes

- 43da0b9: Needs `@boldare/askdare` 0.9: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.8 doesn't get it from its `^` range.
- 7620fda: `gen_ai.provider.name` names the provider that answered: `openrouter` for a handler with `provider: openRouter()`, `openai` as before otherwise.

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0

## 0.2.0

### Minor Changes

- 9ff14aa: Each `execute_tool` span's `gen_ai.tool.type` now follows the tool call's `kind`: `function` for a `defineTool`, `extension` for an `httpTool` or an MCP tool, `datastore` for web search. Until now every tool was `function`. The new `askdare.tool.kind` attribute keeps askdare's own kind (`function`, `http`, `mcp` or `web_search`), and an `httpTool` call that got an answer adds `http.response.status_code`. Spans still never carry URLs, headers, arguments or results.

### Patch Changes

- Updated dependencies [71ad627]
- Updated dependencies [5a6792c]
- Updated dependencies [932cd1c]
- Updated dependencies [325a0f5]
- Updated dependencies [98ac49f]
- Updated dependencies [a6ed242]
- Updated dependencies [92e1ae6]
- Updated dependencies [0c790cc]
- Updated dependencies [e872465]
- Updated dependencies [c305b56]
- Updated dependencies
- Updated dependencies [a147682]
- Updated dependencies [5ea7014]
- Updated dependencies [0abdf89]
- Updated dependencies [18e6611]
- Updated dependencies [6979228]
- Updated dependencies [e6eb63c]
  - @boldare/askdare@0.8.0

## 0.1.5

### Patch Changes

- Updated dependencies [16d0e6a]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [6a5145f]
- Updated dependencies [c5b0d70]
- Updated dependencies [6a5145f]
- Updated dependencies [91c2e87]
- Updated dependencies [6a5145f]
  - @boldare/askdare@0.7.0

## 0.1.4

### Patch Changes

- Updated dependencies [6580516]
- Updated dependencies [5a837ba]
- Updated dependencies [c8e4269]
- Updated dependencies [225577a]
- Updated dependencies [87c0d04]
- Updated dependencies [e2386f1]
- Updated dependencies [64af8bb]
- Updated dependencies [ff7c762]
- Updated dependencies [e903330]
- Updated dependencies [1107680]
- Updated dependencies [94ed842]
  - @boldare/askdare@0.6.0

## 0.1.3

### Patch Changes

- Updated dependencies [7f962ab]
- Updated dependencies [2be0e0a]
- Updated dependencies [8744972]
- Updated dependencies [b5f3c44]
- Updated dependencies [1b5c112]
- Updated dependencies [6aacbb8]
- Updated dependencies [5d745bf]
- Updated dependencies [1f19a17]
- Updated dependencies [08a1b01]
- Updated dependencies [0c0ccda]
- Updated dependencies [1b94b92]
- Updated dependencies [fe8f7d8]
- Updated dependencies [5aecb96]
- Updated dependencies [c8ed689]
- Updated dependencies [a190bcd]
- Updated dependencies [8fba8ee]
  - @boldare/askdare@0.5.0

## 0.1.2

### Patch Changes

- Updated dependencies [de9caf4]
- Updated dependencies [ca03828]
- Updated dependencies [82af455]
- Updated dependencies [1e30933]
- Updated dependencies [95fb6e2]
- Updated dependencies [e1fadd3]
- Updated dependencies [c994c50]
- Updated dependencies [3c7a2ca]
- Updated dependencies [4ff33c4]
  - @boldare/askdare@0.4.0

## 0.1.1

### Patch Changes

- Updated dependencies [91e6826]
- Updated dependencies [d08bd22]
- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0

## 0.1.1-rc.0

### Patch Changes

- Updated dependencies [9cb8282]
- Updated dependencies [bca8d48]
- Updated dependencies [9fed4d3]
- Updated dependencies [35ee326]
- Updated dependencies [7357c6f]
  - @boldare/askdare@0.3.0-rc.0

## 0.1.0

### Minor Changes

- e3e51ba: New add-on: `otelUsage()` records every askdare chat turn as OpenTelemetry spans for `createChatHandler({ onUsage })`. Each turn is a `chat <model>` span with token counts, the finish reason and pseudonyms; each tool call is an `execute_tool <name>` span inside it. Attributes follow the GenAI semantic conventions, and no message text is recorded.

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [ac878e6]
- Updated dependencies [7c9fb36]
- Updated dependencies [66da550]
- Updated dependencies [c0c1a7f]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [d789913]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [9540d46]
- Updated dependencies [1c45e8a]
- Updated dependencies [8608d69]
- Updated dependencies [94a1e30]
- Updated dependencies [8d81c46]
- Updated dependencies [eb7b7aa]
  - @boldare/askdare@0.2.0

## 0.1.0-rc.0

### Minor Changes

- e3e51ba: New add-on: `otelUsage()` records every askdare chat turn as OpenTelemetry spans for `createChatHandler({ onUsage })`. Each turn is a `chat <model>` span with token counts, the finish reason and pseudonyms; each tool call is an `execute_tool <name>` span inside it. Attributes follow the GenAI semantic conventions, and no message text is recorded.

### Patch Changes

- Updated dependencies [1a1659f]
- Updated dependencies [7c9fb36]
- Updated dependencies [9bd1b16]
- Updated dependencies [05076dc]
- Updated dependencies [45ef7de]
- Updated dependencies [48ddabf]
- Updated dependencies [94a1e30]
  - @boldare/askdare@0.2.0-rc.0
