# Tools

Tools are server-side functions the model may call during a conversation: look up an order, check a price, fetch the weather. You describe the arguments with a Zod schema; askdare validates every call before your code runs.

```ts
// tools.ts
import { defineTool } from '@boldare/askdare';
import { z } from 'zod';

export const orderStatus = defineTool({
  name: 'get_order_status',
  description: 'Status of an order by its number. Use it when the visitor asks about an order.',
  input: z.object({
    orderNumber: z.string().regex(/^\d{6}$/).describe('Six-digit order number'),
  }),
  execute: async ({ orderNumber }, { signal }) => {
    const response = await fetch(`https://shop.example.com/api/orders/${orderNumber}`, { signal });
    if (!response.ok) return { error: 'No such order.' };
    const order = (await response.json()) as { status: string };
    return { orderNumber, status: order.status };
  },
});
```

```ts
// askdare.config.ts
defineBot({
  // …
  tools: [orderStatus],
});
```

## How a call works

1. The model decides to call a tool and proposes arguments.
2. askdare validates them with your schema. Invalid arguments go back to the model as an error, and `execute` doesn't run.
3. `execute` runs on your server, with a timeout (`timeoutMs`, 10 seconds by default). Several calls in one step run in parallel.
4. Whatever `execute` returns goes back to the model as JSON. Return `{ error: '…' }` for failures the model should explain; a thrown error reaches the model as a generic failure.
5. The visitor sees only a short status ("Using get_order_status…"), never the arguments or the result.

A bot makes at most `limits.maxSteps` model calls per message (default 5); the last one must answer in words.

## Calling your own API with `httpTool`

When a tool only calls one endpoint of your own API, `httpTool` writes the `fetch`, the timeout and the size checks for you, and makes sure the model can't send the request anywhere else ([ADR-0038](adr/0038-tools.md)):

```ts
import { httpTool } from '@boldare/askdare';
import { z } from 'zod';

export const orderStatus = httpTool({
  name: 'order_status',
  description: 'Looks up the status of one of the signed-in customer’s orders.',
  input: z.object({ orderId: z.string().regex(/^[A-Z0-9]{8}$/) }),
  url: 'https://shop.example.com/api/orders/{orderId}',
  headers: (context) => ({
    authorization: `Bearer ${process.env.SHOP_API_TOKEN}`,
    'x-customer': context.identity?.id ?? '',
  }),
  response: (body: { status: string; eta: string | null }) => ({ status: body.status, eta: body.eta }),
});
```

It builds an ordinary tool, so it goes in `tools` like any other, and `replies`, `ui` and `timeoutMs` work as they do for `defineTool`.

### The URL template

- **An absolute `https:` URL**, fixed when the tool is defined. `http:` works only for `localhost`, `127.0.0.1` and `[::1]`, and not in production.
- **Placeholders only in the path,** after the host: `https://{tenant}.example.com/` or `https://shop.example.com:{port}/` is refused at startup. The scheme, host, port and the path before the first placeholder never change.
- **Each `{field}` names a top-level field of `input`** with a string, number, boolean, enum or literal schema, required and not nullable. A typo fails at startup, not mid-chat.
- **Each value is encoded with `encodeURIComponent`,** so it stays inside its segment: a `?`, `#`, `@` or `:` in it is sent as data, never as part of the URL's structure. An empty value, `.`, `..`, or a value with `/`, `\` or `%` fails the call before anything is sent, since a server or proxy that decodes the path before routing it would read more segments into it. The filled URL is checked again: the same origin, the same prefix, nothing the URL parser changed.
- **No query or fragment in the template.** Query parameters come from `query: (input, context) => ({ … })`, set through `URLSearchParams`; a `null` or `undefined` value leaves the parameter out.
- **Write the path as a URL keeps it:** no `.` or `..` segments, no `//`, no spaces or other characters that need encoding.

Constrain the fields as tightly as you can (`.regex()`, `.enum()`, `.int()`): what a field accepts is what the model can put in your URL.

### The request

- **`GET` by default.** `POST`, `PUT`, `PATCH` and `DELETE` take a `body: (input, context) => …`, sent as JSON. `query`, `headers`, `body` and `response` may be async.
- **Headers come from your server only:** `headers(context)` may be async and gets the same verified context as `execute` (`identity`, `visitorId`, `locale`, `source`). Nothing of the visitor's own request is forwarded: no cookies, no `Authorization`, no IP headers. askdare adds `accept: application/json`, and `content-type: application/json` with a body.
- **Redirects aren't followed.** A `3xx` is a failed call.
- **`timeoutMs`** (10 seconds by default) covers the request, reading the body and `response` together, and the call stops when the visitor's turn ends.

### The response

- **Only a `2xx` with a JSON content type counts** (`application/json`, or a `+json` type such as `application/problem+json`). A `204 No Content` or `205 Reset Content` counts, with `null` as its body.
- **Anything else fails the call,** and the model sees `{ "error": "http_error", "status": 404 }`: the status code, never the body. A body that isn't valid JSON fails the same way.
- **The body is read up to `maxResponseBytes`** (64 KB by default, at most 1 MB). A longer one fails the call, and the model sees that the tool returned too much data.
- **`response(body, { status })` shapes the body into what the model sees.** Without it, the whole body goes on. If it throws, the call fails, and the report keeps the server's status. The body is your server's answer, unchecked: type it as you expect it, check what matters, and return only the fields the model needs. Then the usual 16,000-character cap applies, and `toolResults: 'untrusted'` wraps it as for any tool.

### Methods that change something

Any method but `GET` acts on something, so `httpTool` refuses it at startup unless it says what the visitor approves, or that nobody does:

```ts
export const cancelOrder = httpTool({
  name: 'cancel_order',
  description: 'Cancels one of the signed-in customer’s orders when they ask to.',
  input: z.object({ orderId: z.string().regex(/^[A-Z0-9]{8}$/) }),
  url: 'https://shop.example.com/api/orders/{orderId}/cancel',
  method: 'POST',
  // The visitor approves each call in the chat before it is sent.
  approval: { summary: ({ orderId }) => `Cancel order ${orderId}` },
  headers: (context) => ({ authorization: `Bearer ${process.env.SHOP_API_TOKEN}` }),
  body: () => ({ reason: 'customer_request' }),
});
```

`approval` works as for any tool ([Approving a call](#approving-a-call)). With `approval: false` instead, the call is sent as soon as the model makes it: the model decides alone, and a visitor can talk it into calling. Only do that for actions a visitor may take at will, and see the rules below.

### Whose data it returns

The endpoint decides whose data it returns, not the model. `{orderId}` is whatever the model passed, and a visitor can ask for anyone's order number. Your API must check that the order belongs to the caller, from what your server sends in `headers` (the verified `context.identity`), never from the arguments.

### Limits and logs

Every `httpTool` call counts as a remote call: at most `limits.remoteCalls.perTurn` per turn (5 by default) and `perBotPerDay` and `perVisitorPerDay` per day ([Limits](configuration.md#limits)). A call counts as it starts, and a failed one stays counted. Past a limit, the call fails without being sent, and the model is told to answer without it.

askdare never logs the filled URL (a path can hold an email), the headers, the arguments or the body. A failure is logged by its error's class only, and the [usage report](observability.md#what-the-reports-contain) gives the call's `kind` (`http`) and status code.

### Before and after

Where the International Space Station is, from wheretheiss.at's public API, written both ways. With `defineTool`, the tool writes the request and its checks itself:

```ts
import { defineTool } from '@boldare/askdare';
import { z } from 'zod';

/** What wheretheiss.at answers, the fields the tool keeps. */
interface WhereTheIss {
  latitude: number;
  longitude: number;
  altitude: number;
  velocity: number;
  timestamp: number;
}

export const issPosition = defineTool({
  name: 'get_iss_position',
  description: 'Where the International Space Station is right now, from wheretheiss.at.',
  input: z.object({}),
  kind: 'http',
  execute: async (_input, { signal }) => {
    const response = await fetch('https://api.wheretheiss.at/v1/satellites/25544', {
      headers: { accept: 'application/json', 'user-agent': 'my-app/1.0 (+https://example.com)' },
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return { error: 'The ISS position is unavailable right now.' };
    const text = await response.text();
    if (text.length > 64_000) return { error: 'The ISS position is unavailable right now.' };
    const body = JSON.parse(text) as WhereTheIss;
    return {
      latitude: body.latitude,
      longitude: body.longitude,
      altitudeKm: Math.round(body.altitude),
      speedKmh: Math.round(body.velocity),
      observedAt: new Date(body.timestamp * 1000).toISOString(),
    };
  },
});
```

With `httpTool`, what is left is the URL, the headers and the fields to keep. Refusing redirects, skipping the framework's fetch cache, the size cap and the status and content type checks come with it:

```ts
import { httpTool } from '@boldare/askdare';
import { z } from 'zod';

export const issPosition = httpTool({
  name: 'get_iss_position',
  description: 'Where the International Space Station is right now, from wheretheiss.at.',
  input: z.object({}),
  url: 'https://api.wheretheiss.at/v1/satellites/25544',
  headers: () => ({ 'user-agent': 'my-app/1.0 (+https://example.com)' }),
  // WhereTheIss as above.
  response: (body: WhereTheIss) => ({
    latitude: body.latitude,
    longitude: body.longitude,
    altitudeKm: Math.round(body.altitude),
    speedKmh: Math.round(body.velocity),
    observedAt: new Date(body.timestamp * 1000).toISOString(),
  }),
});
```

A failed call now reaches the model as `{ "error": "http_error", "status": 503 }` rather than your own sentence, and the bot's instructions can say what to do then. `ui` and `replies` go on either version unchanged.

[Mission Control](https://askdare.vercel.app/examples/space), the live bot on this site, keeps its `get_iss_position` on `defineTool` ([the source](../site/examples/space/tools.ts)), because `httpTool` sends its one request on every call and the live tool needs more than that:

- **A cache shared by every visitor.** wheretheiss.at allows about one request a second per IP, and a host's outgoing addresses are shared with its other customers, so the live tool answers from a copy for 10 seconds, shared by all instances through the site's Upstash database, and only then asks again. `httpTool` has no step before its request where a cache could answer.
- **An older copy when the API fails.** Within 10 minutes, the card shows the last position with its time instead of an error.
- **Two requests.** The country below the station comes from a second endpoint, with the position's coordinates.

So reach for `httpTool` when every call should reach the endpoint, as for your own API, where the answer is the visitor's and must be current. When calls may share an answer, or one call makes several requests, keep `defineTool` and your own `fetch`.

## Reply options

A tool can turn its result into options the visitor clicks instead of typing, shown as buttons under the answer. You decide them in code, so they are the same every time the result is:

```ts
export const orderStatus = defineTool({
  name: 'get_order_status',
  // … description, input and execute as above
  replies: (order) =>
    order.status === 'shipped'
      ? ['Track the parcel', 'Cancel the order', 'Talk to a person']
      : undefined,
});
```

- `replies` gets the result of a successful call, typed from `execute`. It's the result as the model received it, parsed back from JSON (a `Date` is a string by then), so the options come back the same after a reload. A call that failed, timed out or returned too much data defines none.
- A click sends the option's text as the visitor's own message, exactly as if they had typed it. It doesn't run the tool or anything else by itself: the model reads the message and decides, as always. So write options the visitor would say ("Track the parcel"), not commands.
- The model never sees the options, and the visitor never sees the result: only the options reach the browser.
- askdare keeps at most 4 options of up to 80 characters, one line of plain text each, and drops the rest: empty, repeated or too long ones, any with invisible characters, and any that contain a link or something that looks like one (`example.com`). Return `undefined` or `[]` to offer none. If `replies` throws, the answer comes without options and the error is logged.
- Only the latest answer shows options, and they disappear once the visitor sends anything. When several calls in one answer define options, the last call's win.

[Reply options](reply-options.md) has more flows, options in several languages, and when to let the model suggest options instead.

## Cards for the visitor

A tool can also pick what the visitor may see of its result, for a card, a list or a table that your own React component draws under the answer ([ADR-0017](adr/0017-tool-renderers.md)):

```ts
export const findSlots = defineTool({
  name: 'find_slots',
  description: 'Free consultation slots on a day.',
  input: z.object({ day: z.string() }),
  execute: async ({ day }) => calendar.freeSlots(day),
  ui: (result) => ({ day: result.day, slots: result.slots.map((slot) => slot.start) }),
});
```

- **Only what `ui` returns reaches the browser,** never the result itself. Pick the fields a visitor may see: no internal IDs, costs or notes, nothing about other customers. The visitor can read the payload in their browser even where no component shows it.
- **Keep `ui` pure.** It gets the result as the model received it, parsed back from JSON (a `Date` is a string by then), and runs again on every reload to bring the card back. The same result must give the same payload; a reload after a deploy shows what your current `ui` returns.
- **Limits.** Return plain JSON of at most 8 KB and 8 levels of arrays and objects, or `undefined` or `null` for no card. A payload over a limit is dropped whole and the tool's name is logged. An answer shows at most 4, in call order. A call that failed, timed out or returned too much data shows none. If `ui` throws, the answer comes without that card and the error is logged.
- **The model still sees the whole result** and writes about it as usual. If the card should speak for itself, say so in the tool's description or the bot's instructions.
- **Drawing the card** is your React component, registered with `Root`'s `toolRenderers` in the chat inside your page ([Tool cards](react.md#tool-cards)). The payload's type comes from `ui`, and the tool's name stays a literal, so a page types its components from the tool with `import type`. In the script-tag widget, a bot draws them when its iframe shows your own page (`embedPath`, [Embedding](embedding.md#your-own-page-in-the-iframe)); askdare's own iframe page has no components to draw them with.

## Approving a call

A tool that acts for the visitor (books a demo, cancels an order, sends an email) can wait for their approval: the chat shows what the call will do, with **Approve** and **Decline**, and the tool runs only after Approve ([ADR-0038](adr/0038-tools.md), decision 4).

```ts
export const bookDemo = defineTool({
  name: 'book_demo',
  description: 'Books a 30-minute demo at the day and time the visitor named.',
  input: z.object({ day: z.string(), time: z.string(), email: z.email() }),
  approval: {
    summary: ({ day, time, email }) => `Book a demo on ${day} at ${time} for ${email}`,
  },
  execute: async (input, { identity }) => calendar.book(input, identity),
});
```

What happens:

1. The model calls `book_demo`. askdare validates the arguments as for any call, but doesn't run the tool. The step's other calls run as usual.
2. The answer ends with a card: your `summary` of the arguments, with Approve and Decline. The model's text before the call, if it wrote any, shows above it.
3. **Approve** runs the tool with the arguments the conversation stored when the model made the call, never with anything the browser sends, and the model writes a new answer with the result. **Decline** tells the model `{"status":"declined"}`, and it writes a new answer too ("All right, I didn't book it").
4. If the visitor writes a message instead, or 10 minutes pass, the card expires and the model is told `{"status":"not_approved"}` with their next message. It can ask again.

The rules:

- **The summary is what the visitor consents to,** so put in it the values the model chose that matter: the day, the amount, the address. It is plain text of at most 200 characters, one line, never Markdown. A summary that throws, or breaks a rule, fails the call, and the tool's name is logged, never the summary or the arguments. It runs again on every reload, from the stored arguments, so keep it pure.
- **One card per answer.** A second call of an approval tool in the same answer isn't shown; the model is told `{"status":"one_at_a_time"}`.
- **Approval is consent, not authentication.** The card proves the visitor clicked Approve on that summary, not who they are. The tool still decides whose account it acts on from the verified `context.identity` ([Identity](identity.md)), never from the arguments. On an anonymous bot, a visitor can only act on what an anonymous visitor may.
- **Answering costs a model call.** Approving or declining is a turn like a message: the same limits, budgets and usage report.
- **The model is told** that the visitor approves the call in the chat before it runs: askdare adds a fixed sentence to the tool's description.
- **Elsewhere:** in the console's playground the card shows what would be approved, but can't be answered, and the tool doesn't run. In [`askdare eval`](eval.md) the turn ends at the card too: nothing is approved, and the `tools` check counts the requested call.

The card is the `ToolApproval` primitive ([React](react.md#approving-a-tool-call)) in the default look, in the script-tag widget too, with its texts in [`approval.*`](texts.md).

### Try it: a launch watchlist

On [Mission Control](https://askdare.vercel.app/examples/space), ask "Remind me about the next Falcon 9 launch". The bot finds the launch and asks you to approve a sentence like "Add Falcon 9 Block 5 | Starlink Group 12-4 to your watchlist?" before anything is written. Approve, and the list shows as a card; decline, and the bot says it didn't add it. The tool ([the source](../site/examples/space/tools.ts)):

```ts
export const addToWatchlist = defineTool({
  name: 'add_to_watchlist',
  description: "Adds an upcoming launch to the visitor's watchlist when they ask to be reminded of it…",
  input: z.object({ launch: z.string().min(3).max(120) }),
  approval: { summary: ({ launch }) => `Add ${launch} to your watchlist?` },
  execute: async ({ launch }, { visitorId, locale }) => {
    const answer = await upcomingLaunches();
    if ('error' in answer) return unavailable('The launch schedule');
    const found = findLaunch(answer.value, launch);
    if (!found) return { error: `No single upcoming launch is called "${launch}". …` };
    const result = await spaceWatchlist().add(visitorId, { name: found.name /* … */ });
    // …
  },
});
```

- **Whose list it is comes from the context:** `visitorId`, the pseudonymous ID askdare gives the chat. The arguments name only the launch, so a visitor can't talk the model into writing to someone else's list.
- **What is written is checked again:** the launch must be on the schedule the tool reads itself, so the model's text never lands in the list as it is.
- **It's a demo, and fictional:** nothing is sent to anyone, a list holds five launches and lasts a day from its first one, and nothing about the visitor is kept but that ID.

## Tools from an MCP server

A bot can use the tools of a remote [MCP](https://modelcontextprotocol.io) server your site already runs or buys (a CRM, a booking system, a docs server) with the add-on [`@boldare/askdare-mcp`](../packages/askdare-mcp). askdare is the MCP client: it lists the server's tools, checks each call and calls the server itself, so the timeout, the output cap, the untrusted wrapper, the remote call limits and the visitor's approval all apply ([ADR-0038](adr/0038-tools.md), decision 1). It never uses OpenAI's hosted MCP tool. For a working example, see [Answers from your code, through MCP](recipe-mcp.md): this site's docs bot asks DeepWiki's public MCP server about askdare's source.

```bash
pnpm add @boldare/askdare-mcp
```

```ts
import { mcpTools } from '@boldare/askdare-mcp';

const crm = mcpTools({
  server: 'crm',
  url: 'https://mcp.example.com/mcp',
  headers: (context) => ({ authorization: `Bearer ${process.env.CRM_MCP_TOKEN}` }),
  allow: [
    'find_contact',
    {
      name: 'create_ticket',
      approval: { summary: (input) => `Create the ticket "${String(input.title)}"` },
    },
  ],
});

defineBot({ tools: [...crm, orderStatus] });
```

The model sees the tools as `crm__find_contact` and `crm__create_ticket`, so two servers can't collide with each other or with your own tools.

### The allowlist

`allow` is required and names each tool the bot may use. A tool the server lists but `allow` doesn't name doesn't exist for the bot: the model never sees it, and a call to it is an unknown tool. Tool names with characters other than letters, digits, `_` and `-` can't be allowed.

The description and input schema come from the server's `tools/list`, read before a turn and reused for 10 minutes by every turn of the server instance. If the listing fails (5 s), the server's tools sit out the turns for 30 seconds before it is tried again, and `onError` hears about it once until a listing succeeds. Before each call, askdare checks the arguments against the listed schema; a schema OpenAI's strict mode can't take is sent with `strict: false`. A tool whose schema askdare can't check, or whose description is longer than 4,000 characters, is left out, and `askdare doctor` says why.

### Fixed arguments

An `allow` entry's `arguments` fixes a tool's arguments to values from your code, which the model can't change:

```ts
allow: [
  { name: 'ask_wiki_question', arguments: { repoName: 'acme/docs' } },
  // A function of the call's context, as `headers` gets it: a value per visitor.
  { name: 'find_order', arguments: { tenant: (context) => context.identity?.id ?? 'guest' } },
],
```

- Fixed arguments leave the schema the model gets, and a call in which the model sets one is refused. askdare merges them into the model's arguments and checks the result against the tool's full schema before the call.
- A value is JSON, or a function that returns JSON. A function runs on every call, so it handles an anonymous visitor (`identity` undefined) itself.
- Only top-level properties can be fixed, each as a whole. A fixed name the schema doesn't list, a value that doesn't fit it, a schema that combines schemas at its root (`anyOf`, `allOf`, `$ref` and the like), or a `$ref` elsewhere that may lead into a fixed property leaves the tool out, and `doctor` fails.
- The fingerprint stays the server's definition, and `approval.summary` gets only the model's arguments.

### Approval and `readOnlyHint`

A tool that may change something needs the visitor's [approval](#approving-a-call). An MCP server says a tool only reads with the annotation `readOnlyHint: true`; such tools run without approval. Any other tool needs one of these in `allow`:

- `approval: { summary }`: the visitor approves each call, with the sentence `summary` writes from the arguments;
- `approval: false`: it runs without approval, whatever the server says.

A tool with neither is left out, and `doctor` warns. `readOnlyHint` is the server's word, not a guarantee: read what a tool does before you trust it, and give a tool from a server you don't control a summary even when it says it only reads.

### Where the data goes

- **To the MCP server:** whatever the model passes in the arguments, which can include what the visitor typed, goes to the server with your fixed arguments, under the server's own retention and residency, not OpenAI's. Treat it as you would any processor of the visitor's data, in your privacy notice too.
- **Headers** come from your `headers(context)`: for a call, `context` has the bot, the locale, `source`, the pseudonymous `visitorId` and the verified `identity` of a signed-in visitor, so you can send a token minted for that user. A listing is shared by every visitor, so its `context` is `{ operation: 'list' }` only. Headers are never logged and never reach OpenAI or the browser; nothing of the visitor's request (cookies, `Authorization`, IP headers) is forwarded.
- **Back to the model:** the text of the result and its `structuredContent`, or one of them when they carry the same data: a string as the text, other JSON as `structuredContent`. Both are wrapped as untrusted data whatever your `toolResults` says, within the 16,000-character cap. Images, audio and resources are dropped and never fetched. An `isError` result is a failed call, and the model sees askdare's "The tool failed.", never the server's text.
- **Logs:** askdare logs the tool's name and an error's class, never the URL, headers, arguments or results.

Each call gets a connection of its own, so one visitor's headers never carry another's call. The client declares no capabilities: a server can't ask for sampling, roots or elicitation, so it can't make the model write, read your files or prompt the visitor. Redirects fail the request, each response is read up to 1 MB, and a call takes at most `timeoutMs` (10 s by default, at most 30 s). Every call counts against `limits.remoteCalls`, like an `httpTool`'s.

### Fingerprints

A server can change a tool's description or schema at any time, and a changed description is a new instruction to your model. `askdare doctor` prints a fingerprint of each allowed tool's definition (its name, description, input schema and `readOnlyHint`):

```
✓ MCP server "crm" fingerprints: find_contact sha256:3f…, create_ticket sha256:9b…
```

Pin it in `allow` to be told about changes: `{ name: 'find_contact', fingerprint: 'sha256:3f…' }`. When the server's definition no longer matches, the tool sits out every turn, `onError` hears about it, and `doctor` warns, until you read the new definition and pin its fingerprint.

### `doctor`

For each server, `askdare doctor` checks that it answers and lists its tools within 5 s (with the headers of a listing), that every name in `allow` exists and can be used, that each fixed argument fits the tool's schema, and that no pinned fingerprint changed, then prints the fingerprints. A function's value is only known at a call, so `doctor` checks its name only.

## Rules

- **Every field is required.** OpenAI's strict mode demands it: use `.nullable()` instead of `.optional()`. `defineTool` fails at startup otherwise.
- **Describe well.** The model picks tools by `description` and fills fields by their `.describe()`.
- **Never trust the model with identity.** The model can be talked into anything, so a tool must not take user IDs, emails or permissions from its arguments. The second argument of `execute` holds what askdare verified: `botId`, `visitorId` (pseudonymous, created by the server), `locale`, `identity` (the signed-in user, when your site [identifies](identity.md) them), `source` (`'chat'`, the console's `'console'` playground, or `'eval'` for [test runs](eval.md), so a tool with side effects can stub them) and an abort `signal`.
- **Ask before acting.** A tool that changes data (places an order, sends an email) should wait for the visitor's [approval](#approving-a-call), or act only on what a visitor may do at will. An `httpTool` with any method but `GET` needs `approval`: a summary, or `false` to run without one.
- **A tool that calls another server** itself can say `kind: 'http'` in `defineTool`, so its calls count against the remote call limits and its failures are logged by class only, like an `httpTool`'s. An MCP server's tools have `kind: 'mcp'`.
- **Keep results small.** Return the fields the model needs. Large results cost input tokens on every later message.
- **Keep it under about 20 tools per bot.** More tools make the model slower and less accurate.
- **Reserved names.** `file_search` (a knowledge base in a vector store), `search_knowledge` (a knowledge base in your own index, see [Knowledge base](knowledge-base.md#your-own-index)), `web_search` ([web search](knowledge-base.md#web-search-as-a-fallback)) and `suggest_replies` (reply options, `widget.replies: 'suggest'`) are built in; `defineBot` refuses a tool with any of these names. `suggest_replies` runs none of your code and shows no status to the visitor.

The demo site has working examples in [`site/tools.ts`](../site/tools.ts), `book_call` among them, which waits for approval. [Mission Control](https://askdare.vercel.app/examples/space) runs three tools on live public APIs, with cards, reply options and a shared cache: its code is in [`site/examples/space/`](../site/examples/space).

[Examples](examples.md) has recipes that put tools together with cards, reply options, forms and handoff: order status, booking a consultation, a product page assistant.
