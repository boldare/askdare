# @boldare/askdare-mcp

Tools from a remote [MCP](https://modelcontextprotocol.io) server for [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare) bots: a CRM, a booking system or a docs server your site already runs or buys, without wrapping each tool by hand.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-mcp)

askdare is the MCP client. It lists the server's tools, checks every call and calls the server itself from your app's server, so askdare's timeout, output cap, untrusted wrapper, remote call limits and the visitor's approval all apply ([ADR-0038](https://github.com/boldare/askdare/blob/main/docs/adr/0038-tools.md), decision 1). It doesn't use OpenAI's hosted MCP tool, and works on every provider path. The server must be reachable from your app, not from OpenAI.

It speaks Streamable HTTP only, through the official MCP SDK client (`@modelcontextprotocol/client`, pinned).

## Install

```bash
npm install @boldare/askdare-mcp
```

## Use

```ts
// askdare.config.ts
import { defineBot } from '@boldare/askdare';
import { mcpTools } from '@boldare/askdare-mcp';

const crm = mcpTools({
  server: 'crm',
  url: 'https://mcp.example.com/mcp',
  headers: () => ({ authorization: `Bearer ${process.env.CRM_MCP_TOKEN}` }),
  allow: [
    // The server marks it readOnlyHint: true, so it runs without approval.
    'find_contact',
    // It may write: the visitor approves each call with this sentence.
    {
      name: 'create_ticket',
      approval: { summary: (input) => `Create the ticket "${String(input.title)}"` },
    },
  ],
});

export const support = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL ?? '',
  instructions: 'You help customers of Example Ltd.',
  tools: [...crm],
});
```

The model sees the tools as `crm__find_contact` and `crm__create_ticket`. Run `npx @boldare/askdare doctor` to check the server and print each tool's fingerprint.

## Options

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `server` | `string` | required | A label, `[a-z0-9_-]`, at most 32 characters. Tools are named `<server>__<tool>`. |
| `url` | `string` | required | The Streamable HTTP endpoint: `https:`, or `http:` for `localhost`, `127.0.0.1` and `[::1]` outside production. No credentials in it. |
| `headers` | `(context) => Record<string, string>` | none | Headers for the server, such as its token. May be async. See [Headers](#headers). |
| `allow` | `(string \| { name, fingerprint?, approval?, arguments? })[]` | required | The tools the bot may use, at most 64. |
| `timeoutMs` | `number` | `10000` | How long a call may take, 100 to 30,000 ms. |

An `allow` entry:

- `name`: the tool's name as the server lists it, letters, digits, `_` and `-`;
- `approval`: `{ summary: (input) => string }` makes the visitor approve every call with that sentence; `false` runs it without approval; absent, it runs without approval only if the server marks it `readOnlyHint: true`, and is left out otherwise;
- `fingerprint`: the one `doctor` printed for the tool. When the server's definition changes, the tool sits out every turn until you pin the new one.
- `arguments`: values for the tool's arguments from your code, never from the model, such as `{ repoName: 'acme/docs' }`. A value is JSON, or a function of the call's context. See [Fixed arguments](#fixed-arguments).

## What it does

- **Only the allowed tools exist.** A tool the server lists but `allow` doesn't name never reaches the model, and a call to it is an unknown tool.
- **Definitions come from the server.** The description and input schema come from `tools/list`, read before a turn and reused for 10 minutes by every turn of the instance. A listing that fails or takes over 5 s leaves the server's tools out of the turn; `onError` hears about it once until a listing succeeds, and it is tried again after 30 s.
- **Arguments are checked** against the listed schema before the call, with `@cfworker/json-schema` (bundled in the SDK), which interprets the schema and never fetches a remote `$ref`. The schema goes to the model with `strict: true` only when it surely fits OpenAI's strict mode, and `strict: false` otherwise. A tool whose schema can't be checked, or whose description is longer than 4,000 characters, is left out.
- **Results:** the text content and `structuredContent` go to the model. When the text is the same data as `structuredContent` (the same string, or JSON equal to it or to its `{ result }` wrapper), the model gets one copy: a string as `text`, any other JSON as `structuredContent`, as the server sent it. Both are wrapped as untrusted data whatever the bot's `toolResults` says, within askdare's 16,000-character cap. Images, audio and resources are dropped and never fetched, and the model is told how many were (`omittedContent`). An `isError` result is a failed call, and the model sees askdare's "The tool failed.", never the server's text.
- **Calls:** each listing and each call opens its own connection and closes it after, so one visitor's headers never carry another's call. Redirects fail the request; each response is read up to 1 MB. Every call counts against the bot's `limits.remoteCalls` (per turn and per day).
- **No client capabilities:** the client declares no sampling, roots or elicitation and fulfils no input request, so a server can't make the model write, read your files or prompt the visitor.
- **Logs:** askdare logs the tool's name and an error's class, never the URL, headers, arguments or results.

## Headers

`headers(context)` runs on your server for every listing and call, and its headers are never logged or sent to OpenAI or the browser. Nothing of the visitor's request is forwarded.

- For a **call**, `context` is `{ operation: 'call', tool, botId, visitorId, locale, identity, source }`. `identity` is the visitor askdare verified ([Identity](https://github.com/boldare/askdare/blob/main/docs/identity.md)), so you can send a token minted for that user; never trust the tool's arguments for who the visitor is.
- For a **listing**, shared by every visitor of the instance, `context` is `{ operation: 'list' }`.

Return header names and string values; `content-type`, `accept`, `host`, `mcp-session-id` and the other headers the transport sets are refused, and the call fails before anything is sent.

## Fixed arguments

Some arguments are not the model's to choose: the repository a docs bot asks about, or the tenant, project or mailbox a visitor may see. Fix them in `allow`:

```ts
const wiki = mcpTools({
  server: 'deepwiki',
  url: 'https://mcp.deepwiki.com/mcp',
  allow: [
    { name: 'ask_wiki_question', approval: false, arguments: { repoName: 'acme/docs' } },
  ],
});

const crm = mcpTools({
  server: 'crm',
  url: 'https://mcp.example.com/mcp',
  headers: () => ({ authorization: `Bearer ${process.env.CRM_MCP_TOKEN}` }),
  allow: [
    {
      name: 'find_contact',
      // Runs on every call, with what `headers` gets.
      arguments: { tenant: (context) => context.identity?.claims.tenant ?? 'public' },
    },
  ],
});
```

- **The model never sees them.** Fixed arguments leave the schema the model gets, from `properties` and `required`. A call in which the model sets one is refused, and the model is told to leave it out.
- **The merged arguments are checked.** askdare adds the fixed arguments to the model's and checks the result against the tool's full schema before the call. Nothing is sent when it doesn't fit.
- **A function** gets the call's context (`{ operation: 'call', tool, botId, visitorId, locale, identity, source }`) and must return a JSON value. `identity` is undefined for an anonymous visitor, so the function decides what that visitor gets. When it throws, the call fails with its error.
- **Only top-level properties** can be fixed, each as a whole. A property whose own schema uses `anyOf`, `oneOf` or a `$ref` can be fixed, and its value is checked against that schema. A nested property can't: fix the top-level property that holds it. A schema that combines schemas or constrains the properties as a whole at its root (`allOf`, `anyOf`, `oneOf`, `not`, `if`, `$ref`, `patternProperties`, `minProperties`, `const` and the like) leaves the tool out. Outside the fixed properties, a `$ref` must point into `$defs`, `definitions` or a property the model keeps. One that points into a fixed property, to the whole schema, to an anchor or to another document leaves the tool out too.
- **A fixed argument that doesn't fit leaves the tool out.** A name the schema doesn't list at the top level, a value it refuses, or a schema it can't be taken out of keeps the tool out of every turn, `onError` hears about it, and `doctor` fails. A function's value is only known at a call, so `doctor` checks its name only.
- **The fingerprint doesn't change.** It covers the server's definition, not your `arguments`.
- **`approval.summary`** gets only the model's arguments, without the fixed ones.

## Approval and `readOnlyHint`

A tool that may change something needs the visitor's approval ([Approving a call](https://github.com/boldare/askdare/blob/main/docs/tools.md#approving-a-call)): the chat shows your summary with Approve and Decline, and the tool runs only after Approve. `readOnlyHint` is the server's word, not a guarantee. Read what each tool does, and give a tool from a server you don't control a summary even when it says it only reads.

## Fingerprints

A server can change a tool's description or schema at any time, and a changed description is a new instruction to your model. `doctor` prints a fingerprint of each allowed tool (its name, description, input schema and `readOnlyHint`):

```
✓ MCP server "crm" fingerprints: find_contact sha256:3f2a…, create_ticket sha256:9b1c…
```

Pin it in `allow` as `{ name: 'find_contact', fingerprint: 'sha256:3f2a…' }`. When the definition changes, the tool sits out every turn, `onError` hears about it and `doctor` warns, until you read the new definition and pin its fingerprint.

## `doctor`

For each server, `askdare doctor` checks that it answers and lists its tools within 5 s (with the headers of a listing), that every name in `allow` exists and can be used, that each fixed argument fits the tool's schema (a failure), and that no pinned fingerprint changed, then prints the fingerprints.

## Where the data goes

What the model passes to a tool, which can include what the visitor typed, goes to the MCP server with your fixed arguments, under that server's retention and residency, not OpenAI's. List it in your privacy notice as you would any processor of the visitor's data. A compromised or malicious server can try to steer the model through its descriptions and results. Pinned fingerprints, the untrusted wrapper and approval limit what it can do, but only allow servers you trust (`THREAT_MODEL.md`, T39).

## Requirements

`@boldare/askdare` of the same minor, `zod` 4, Node.js 22 or later, on the Node.js runtime.

## License

MIT
