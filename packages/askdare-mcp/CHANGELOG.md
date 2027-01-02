# @boldare/askdare-mcp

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

### Patch Changes

- caf6a81: Dependencies: `@modelcontextprotocol/client` 2.6.0 (from 2.5.0). The add-on's own behavior doesn't change.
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

- 8ec8d41: An `allow` entry takes `arguments`: values your code fixes for a tool's arguments, such as `{ name: 'ask_wiki_question', arguments: { repoName: 'acme/docs' } }`. A value is JSON, or a function of the call's context (what `headers` gets for a call), for a value per visitor such as a tenant from `identity`. Fixed arguments leave the schema the model gets. A call in which the model sets one is refused, and the merged arguments are checked against the tool's full schema before the call. Only top-level properties can be fixed. A fixed argument the schema doesn't list, or a value that doesn't fit it, leaves the tool out of turns, and `askdare doctor` fails. So does a schema askdare can't reliably take the property out of, such as one that combines schemas at its root or refers to the property from elsewhere with `$ref`. Fingerprints don't change. `approval.summary` gets the model's arguments, without the fixed ones.
  
  A result whose text is the same data as its `structuredContent` now reaches the model once. A string, such as FastMCP's `{ result }` wrapper of the text, goes as `text`. Other JSON, the serialized copy the MCP spec asks servers to add, goes as `structuredContent`. Before, the model read both, which doubled the tokens of every such result.

### Patch Changes

- Updated dependencies [0dab595]
- Updated dependencies [84d32b6]
- Updated dependencies [dbaf627]
- Updated dependencies [84cc596]
- Updated dependencies [babb415]
- Updated dependencies [e1e3ac5]
- Updated dependencies [040ac35]
- Updated dependencies [3876043]
- Updated dependencies [94e84da]
- Updated dependencies [e1cf4bb]
  - @boldare/askdare@0.8.1

## 0.1.0

### Minor Changes

- 8c48a38: New package `@boldare/askdare-mcp`: tools from a remote MCP server for a bot, with askdare as the MCP client (ADR-0038, decision 1). `mcpTools({ server, url, headers, allow, timeoutMs })` returns tools for `defineBot({ tools })`, named `<server>__<tool>`:
  
  - only the tools `allow` names exist for the bot; their descriptions and input schemas come from the server's `tools/list`, read before a turn and cached for 10 minutes (a listing that fails leaves the server's tools out, reports once to `onError` and is tried again after 30 s);
  - arguments are checked against the listed schema before the call, and the schema goes to the model with `strict: false` when it doesn't fit strict mode; a schema that can't be checked, or a description over 4,000 characters, leaves the tool out;
  - Streamable HTTP only, an `https:` URL (`http:` for localhost outside production), no redirects, a fresh connection per listing and per call, and no client capabilities (no sampling, roots or elicitation);
  - `headers(context)` comes from your code, with the verified identity for a call, and is never logged or sent to OpenAI;
  - each call has `timeoutMs` (default 10 s, at most 30 s), each response at most 1 MB, and the result's text and `structuredContent` the usual 16,000-character cap; images, audio and resources are dropped, never fetched; an `isError` result is a failed call, and the model sees askdare's text, not the server's;
  - results are always wrapped as untrusted, and every call counts against the remote call limits;
  - a tool the server doesn't mark `readOnlyHint: true` needs the visitor's approval, so `allow` gives it `approval: { summary }` (or `approval: false`); without either it is left out;
  - an `allow` entry may pin `fingerprint`; a tool whose definition no longer matches is left out until you pin the new one. `askdare doctor` checks that the server answers in 5 s, that every allowed tool exists and is usable, and prints each tool's fingerprint.
  
  It depends on the official MCP SDK client, `@modelcontextprotocol/client` 2.4.0, pinned. Use it with `@boldare/askdare` 0.8 or later. See [Tools from an MCP server](https://askdare.vercel.app/docs/tools#tools-from-an-mcp-server).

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
