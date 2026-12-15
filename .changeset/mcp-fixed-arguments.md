---
'@boldare/askdare-mcp': minor
---

An `allow` entry takes `arguments`: values your code fixes for a tool's arguments, such as `{ name: 'ask_wiki_question', arguments: { repoName: 'acme/docs' } }`. A value is JSON, or a function of the call's context (what `headers` gets for a call), for a value per visitor such as a tenant from `identity`. Fixed arguments leave the schema the model gets. A call in which the model sets one is refused, and the merged arguments are checked against the tool's full schema before the call. Only top-level properties can be fixed. A fixed argument the schema doesn't list, or a value that doesn't fit it, leaves the tool out of turns, and `askdare doctor` fails. So does a schema askdare can't reliably take the property out of, such as one that combines schemas at its root or refers to the property from elsewhere with `$ref`. Fingerprints don't change. `approval.summary` gets the model's arguments, without the fixed ones.

A result whose text is the same data as its `structuredContent` now reaches the model once. A string, such as FastMCP's `{ result }` wrapper of the text, goes as `text`. Other JSON, the serialized copy the MCP spec asks servers to add, goes as `structuredContent`. Before, the model read both, which doubled the tokens of every such result.
