# Configuration reference

You configure askdare in two places:

| Where | What | Import |
| --- | --- | --- |
| `askdare.config.ts` | One `defineBot({ … })` per bot: its model, instructions, features, limits and look. | `@boldare/askdare` |
| `app/api/chat/[...path]/route.ts` | One `createChatHandler({ … })` for all bots: secrets, the counter store, the client IP, error reporting, usage reports (`onUsage`) and ratings (`onFeedback`). See [Route handler](route-handler.md). | `@boldare/askdare/next` |
| A page of your app (Server Component) | `getChatConfig({ bots, bot })` for the chat inside a page: see [React](react.md). | `@boldare/askdare/next` |

`defineBot` checks the whole definition when your app starts. It throws a `TypeError` that lists every problem, for example:

```text
[askdare] Invalid bot "Support": id use 1-48 lowercase letters, digits or dashes.
```

`createChatHandler` checks its own options when the route loads. It reads secrets on the first request, so `next build` never needs them.

## Example

```ts
// askdare.config.ts
import { defineBot } from '@boldare/askdare';
import { orderStatus } from './tools';

// Other sites that may embed the chat, comma-separated.
const allowedOrigins = (process.env.ASKDARE_ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

export const bots = [
  defineBot({
    id: 'support',
    model: process.env.ASKDARE_MODEL ?? '',
    instructions: ({ locale }) =>
      `You are the assistant on our website. Answer briefly. Reply in the visitor's language; default to ${locale}.`,
    tools: [orderStatus],
    knowledge: process.env.KB_VECTOR_STORE_ID
      ? { vectorStoreId: process.env.KB_VECTOR_STORE_ID }
      : undefined,
    attachments: { pdf: false },
    voice: process.env.ASKDARE_TRANSCRIBE_MODEL
      ? { model: process.env.ASKDARE_TRANSCRIBE_MODEL }
      : undefined,
    security: { allowedOrigins },
    limits: { dailyTokens: 500_000, messagesPerVisitorPerMinute: 5 },
    widget: {
      title: 'Support',
      locale: 'auto',
      starters: ['Where is my order?'],
      disclosure: { privacyUrl: '/privacy' },
      theme: 'aura',
    },
  }),
];
```

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { upstashStore } from '@boldare/askdare-upstash';
import { bots } from '@/askdare.config';

// Must be a literal in this file; keep it above every bot's limits.turnTimeoutMs.
export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  limits: { store: upstashStore(), globalDailyTokens: 1_000_000 },
});
```

## `defineBot`

`defineBot(definition: BotDefinition): Bot`. The types of every field are exported from `@boldare/askdare`: `BotDefinition`, `BotModel`, `ReasoningEffort`, `Verbosity`, `BotContext`, `BotVersion`, `BotExperiment`, `BotLimits`, `BotSecurity`, `KnowledgeConfig`, `AttachmentConfig`, `VoiceConfig`, `WidgetConfig`, `HandoffConfig`, `HandoffLimits`, `HandoffAvailabilityContext`, `HandoffUnavailable`, `HandoffLink`, `LiveChatConfig`, `LiveChatLimits`, `LiveJoin`, `LiveWholeConversation`, `MessageTimes` and `BotConsent`. `defineForm` and its types come from there too ([Forms and leads](forms.md#the-form)).

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `id` | `string` | required | 1–48 lowercase letters, digits or dashes, starting with a letter or digit. Used in the script tag (`widget.js?bot=<id>`) and in routes. Unique within a handler. |
| `model` | `string \| BotModel` | required | A model ID of the bot's provider, not empty, or `{ id, reasoning: { effort }, verbosity }`. askdare never picks a model for you. See [Model settings](#model-settings). |
| `instructions` | `string \| (context: BotContext) => string` | required | A non-empty string, or a function. See [Instructions](#instructions). |
| `version` | `string` | `'default'` | The name of `instructions`, in every report and admin record. 1–32 lowercase letters, digits or dashes, starting with a letter. See [Prompt versions](#prompt-versions). |
| `versions` | `Record<string, BotVersion>` | none | Other versions of the instructions by name: `{ instructions }`, a string or a function as above. Names as `version`, all different; at most 10 versions with the bot's own. |
| `experiment` | `BotExperiment` | off | `{ name, split }`: each version's share of new conversations, whole numbers from 0 to 100 that add up to 100. `name` follows the rule of `version`. |
| `tools` | `Tool[]` | `[]` | Created with `defineTool`. At most 64, with unique names. The name `file_search` is reserved. Keep it under about 20. See [Tools](tools.md). |
| `pageContext` | `boolean` | `false` | Accepts a page description from `askdare('configure', { context })` and passes it to the model with the visitor's message. Anyone can set it, so it gets no more trust than what visitors type. See [Styling](styling.md#3-page-javascript). |
| `knowledge` | `KnowledgeConfig` | off | Documents the model searches and cites. See [Knowledge](#knowledge). |
| `webSearch` | `WebSearchConfig` | off | Lets the model search the web with OpenAI's hosted tool, by default only after `knowledge` found nothing. The tool name `web_search` is reserved. See [Web search](#web-search). |
| `attachments` | `AttachmentConfig` | off | Images and PDFs from visitors. See [Attachments](#attachments). |
| `voice` | `VoiceConfig` | off | Dictation. See [Voice](#voice). |
| `forms` | `Form[]` | `[]` | Forms the chat can show under an answer, from `defineForm`. At most 10, with unique names. The tool name `show_form` is reserved. Forms the model may show need `onLead` in `createChatHandler`. See [Forms and leads](forms.md). |
| `handoff` | `boolean \| HandoffConfig` | off | Lets the visitor or the model ask for a person: `model`, `button`, `form`, `available`, `content`, `limits`, `live` and `unavailable`. Needs `onHandoff` or `liveChannel` in `createChatHandler`, or `admin.console.live` for a bot with `live`. The tool name `handoff` is reserved. See [Handoff to a person](handoff.md#options). |
| `handoff.live` | `boolean \| LiveChatConfig` | off | A live chat with a person in the same window after the request: `waitMinutes` (1–120, default 10), `idleMinutes` (1–240, default 30), `names` (default `false`), `limits: { perMinute, perConversation }` (default 10 and 200) for the visitor's live messages, `wholeConversation` (default `false`: `true` or `{ maxMessages, maxCharacters }`, 1–1,000 and 4,000–400,000, default 200 and 100,000), the earlier messages in the request's thread, which needs `content: 'transcript'` and a live channel with `earlier()`, and `answerIn` (`'both'` by default, `'channel'` or `'console'`: where a new chat opens), and `join` (default `false`: `true` or `{ checkSeconds, notice }`, with `checkSeconds` from 5 to 60 or `false`, default 15, and `notice` `true` by default), which lets colleagues join a conversation from its review in the admin console though the visitor never asked. `join` needs `admin.console.live`, and the route refuses to load with `answerIn: 'channel'`. A page built with the AI SDK or AG-UI add-on carries no live chat, so such a bot leaves `join` off. `true` takes the defaults. Needs `liveChannel` or `admin.console.live` in `createChatHandler`, as `answerIn` names. See [Live chat](handoff.md#live-chat) and [The whole conversation](handoff.md#the-whole-conversation). |
| `handoff.unavailable` | `HandoffUnavailable` | off | What happens while `available` says nobody is there (ADR-0056): `hide` (`false`, `true` or `'button'`, default `false`), `form` (another form's name or `false`, default `handoff.form`), `message` (plain text up to 500 characters, one string, one per language, or a function) and `link` (`{ url, label }` with an `https:`, `mailto:` or `tel:` URL up to 2,048 characters and a one-line label up to 120 characters, or a function), and `afterMissed` (default `false`: with `true`, the same is offered once a live chat request waited `waitMinutes` with nobody joining, which needs `handoff.live` and a form, `message` or `link`). Functions get what `available` gets and share its two seconds, and after a missed chat get the request's language and no identity. Needs `available`. Not the text key of the same name. See [While nobody is available](handoff.md#while-nobody-is-available). |
| `moderation` | `ModerationConfig` | off | OpenAI moderation of messages, answers or both. See [Guardrails](guardrails.md#moderation). |
| `onInput` | `(text, context) => GuardVerdict \| undefined` | off | Your rule for each visitor message: allow, block or redact. See [Guardrails](guardrails.md#your-own-rules-oninput-and-onoutput). |
| `onOutput` | `(text, context) => GuardVerdict \| undefined` | off | Your rule for each finished answer. Answers are then held back until checked. See [Guardrails](guardrails.md#streaming-while-answers-are-checked). |
| `toolResults` | `'trusted' \| 'untrusted'` | `'trusted'` | `'untrusted'` marks tool results as third-party data for the model. See [Guardrails](guardrails.md#untrusted-tool-results). |
| `security` | `BotSecurity` | own origin only | Sites that may embed the chat. See [Security](#security). |
| `embedPath` | `string` | off: askdare's own page | A page of this app to show in the widget's iframe instead of askdare's, such as `/askdare/support`. A path of the app, outside the chat route, without a query, a fragment or `.`/`..` segments. See [Your own page in the iframe](#your-own-page-in-the-iframe). |
| `limits` | `BotLimits` | see [Limits](#limits) | Rates and budgets. |
| `transparency` | `BotTransparency` | both on | `{ marking, selfDisclosure }`: answers marked as AI-generated, and a bot that says it is an AI when asked. See [Transparency](#transparency). |
| `consent` | `boolean \| BotConsent` | off | Asks for the visitor's consent before the chat, and the server refuses what they send until they agree: `controller`, `privacyUrl`, `version`, `when`, `askAgain` and `record`. `true` takes the defaults. Only for a site whose basis for the chat is consent. See [Consent before the chat](consent.md). |
| `widget` | `WidgetConfig` | see [Widget](#widget) | Texts, language and look. |

### Transparency

Two settings about what the bot is ([ADR-0045](adr/0045-ai-transparency.md)). Both are on for every bot, and hold for all its prompt versions:

```ts
defineBot({
  // …
  transparency: { marking: false, selfDisclosure: false }, // turns both off
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `marking` | `true` | Marks every finished answer the model wrote for software: `ai: true` in the [protocol](protocol.md#answers-generated-by-ai), `ai-disclosure="ai-autonomous"` on the answer's element, and `ai` in the adapters. Visitors see no difference. |
| `selfDisclosure` | `true` | Appends a rule to the instructions, about 60 tokens per model call: when the visitor asks whether they are talking to a person, or seems to think so, the bot is told to say it is an AI assistant, whatever persona your instructions give it. It is an instruction to a model, not a guarantee. |

`askdare doctor` lists each one you turn off as information. Neither changes the visible note, `widget.disclosure`. What the law asks, and what the marks don't cover, is in [Compliance](compliance.md#marking-of-generated-content).

### Model settings

`model` takes the model ID alone, or the ID with its reasoning effort and verbosity ([ADR-0036](adr/0036-model-settings.md)):

```ts
defineBot({
  id: 'support',
  model: {
    id: process.env.ASKDARE_MODEL!,
    reasoning: { effort: 'low' },
    verbosity: 'low',
  },
  instructions: '…',
});
```

| Field | Values | What it does |
| --- | --- | --- |
| `id` | string, required | The model ID of the bot's provider, as in the string form. |
| `reasoning.effort` | `'none'`, `'minimal'`, `'low'`, `'medium'`, `'high'`, `'xhigh'`, `'max'` | How long the model thinks before it answers. Lower is faster and spends fewer output tokens; higher answers harder questions better. OpenAI recommends `low` for chat assistants and customer support. |
| `verbosity` | `'low'`, `'medium'`, `'high'` | How long and detailed the answers are. OpenAI recommends it over asking for brevity in the instructions. |

- **Unset means not sent.** askdare has no default for either: the model's own applies, as with a plain string. A string `model` behaves exactly as before.
- **Every model call of the bot sends the same settings:** each step of a turn, the last one included, and [compaction](#compaction). A different setting between calls would miss the prompt cache.
- **Which values a model takes depends on the model**, and the API can't say in advance: for example, some models reject `none` or `minimal`, and older models take only `verbosity: 'medium'`. The model's page in [OpenAI's docs](https://developers.openai.com/api/docs/models) lists them. `defineBot` checks only that the value is on the lists above, so a typo fails at startup. Run `npx @boldare/askdare doctor` before you deploy a change to the model or its settings: it sends them and names a value the model rejects. In production, a rejected setting fails every turn with `bot_unavailable` ([troubleshooting](troubleshooting.md#the-assistant-is-unavailable)).
- **Raise `limits.maxOutputTokens` with the effort.** Reasoning tokens are output tokens, so at a high effort the model can spend the whole limit thinking and answer nothing. `doctor` warns when the effort is `high` or above and `maxOutputTokens` is under 4,096.
- **Costs:** the effort changes the output tokens of each turn more than any other setting ([Costs](costs.md#choosing-a-model)).
- **On another provider.** On Claude from Anthropic, `reasoning.effort` takes `low`, `medium`, `high`, `xhigh` and `max`, and `verbosity` is refused at startup. With a provider given as a function, the bot answers `bot_unavailable` on its first message instead. On OpenRouter, `verbosity` is refused. See [Model providers](providers.md).

`temperature`, `top_p`, `reasoning.summary`, `reasoning.mode` and `service_tier` are not settings: current reasoning models reject sampling parameters, and the others are left out on purpose ([ADR-0036](adr/0036-model-settings.md), decision 1). Eval runs alone can use OpenAI's Flex tier, with `createChatHandler({ eval: { serviceTier: 'flex' } })` ([Testing answers](eval.md#paying-less-flex)).

### Instructions

`instructions` is a string or a function. The function runs for each request and receives a `BotContext`:

| Field | Type | Meaning |
| --- | --- | --- |
| `locale` | `string` | The validated BCP 47 tag the widget chose. |
| `identity` | `VisitorIdentity \| undefined` | The signed-in visitor, verified with `IDENTITY_SECRET`. `undefined` for anonymous visitors. See [Signed-in visitors](identity.md). |

Put no secrets in instructions. Assume visitors can make the model reveal them.

On a provider that checks that a conversation is append-only, such as Claude, the instructions are read once per turn. A change between turns costs the model's earlier reasoning and part of the prompt cache, so put facts that change, such as the date or a stock level, in a [tool](tools.md) ([Claude from Anthropic](providers.md#claude-from-anthropic)).

### Prompt versions

A bot can keep several versions of its instructions and split new conversations between them ([ADR-0039](adr/0039-prompt-versions.md)):

```ts
defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL!,
  instructions: supportV1,
  version: 'v1',
  versions: { shorter: { instructions: supportShorter } },
  experiment: { name: 'shorter-answers', split: { v1: 90, shorter: 10 } },
});
```

- **A version replaces the instructions only.** The model, tools, knowledge, limits, forms, handoff and widget are the bot's, for every version.
- **Assignment is by visitor and once per conversation.** A new conversation gets a version from a bucket of the visitor's pseudonym (the `visitor` of `onUsage`), the bot and the experiment's name, and keeps it for life, also after the split changes or the visitor signs in. The same visitor lands in the same version in each new conversation.
- **The visitor can neither choose nor see it.** It is sealed in the conversation's encrypted handles.
- **Every report and admin record names the version** that answered, `default` included.
- **Change the text, change the name.** Reports can't tell when a version's text changed under the same name. `askdare eval` can, and runs those cases again ([Unchanged cases](eval.md#unchanged-cases)).

The guide is [Prompt versions](prompt-versions.md): drafting a version, testing it, a 10 % split and promoting it.

### Knowledge

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `vectorStoreId` | `string` | one of the two | A vector store ID: `vs_` followed by letters, digits, `_` or `-`. Usually `process.env.KB_VECTOR_STORE_ID`. The model searches it with OpenAI's file search. |
| `index` | `KnowledgeIndex` | one of the two | Your own index, such as `pgvectorIndex({ embedder, indexId })` from `@boldare/askdare-postgres`. The model searches it with the built-in `search_knowledge` tool. |
| `maxResults` | `number` | `5` | Whole number, 1–50. Chunks the model reads per search. More costs more input tokens. |

A bot has `vectorStoreId` or `index`, not both. Fill either with `npx @boldare/askdare kb sync` (`--index <id>` for your own). See [Knowledge base](knowledge-base.md) and [Own your data](own-your-data.md).

### Web search

Absent, the bot never searches the web. `webSearch: {}` turns it on with the defaults, which need `knowledge`.

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `when` | `'fallback' \| 'always'` | `'fallback'` | `fallback` searches the web only after the documents found nothing, and needs `knowledge`; `always` lets the model search whenever it decides to. |
| `allowedDomains` | `string[]` | any site | 1–100 domains such as `gov.pl`, without `https://`. Subdomains are included. |
| `contextSize` | `'low' \| 'medium' \| 'high'` | OpenAI's | How much of the results the model reads. |
| `liveAccess` | `boolean` | `true` | `false` reads only OpenAI's cached and indexed pages. |
| `country` | `string` | none | A two-letter country code such as `PL` that results are localised for. Never taken from the visitor. |
| `limits.perTurn` | `number` | `2` | Whole number, 1–10. Searches in one message. |
| `limits.perVisitorPerDay` | `number` | `10` | Whole number, 1–1,000. Per visitor or signed-in user per UTC day, and the same per client IP. |
| `limits.perBotPerDay` | `number` | `200` | Whole number, 1–1,000,000. For the bot per UTC day; `onError` hears once when it runs out. |

See [Knowledge base](knowledge-base.md#web-search-as-a-fallback), [Costs](costs.md#web-search) and [Privacy](privacy.md#web-search).

### Attachments

Absent, attachments are off. `attachments: {}` turns them on with the defaults.

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `images` | `boolean` | `true` | PNG, JPEG, WebP and GIF. |
| `pdf` | `boolean` | `true` | PDF documents. |
| `maxBytes` | `number` | `4_000_000` | Largest file in bytes, 1,000–20,000,000. The default fits Vercel's 4.5 MB request limit. |
| `maxPerMessage` | `number` | `3` | Files per message, 1–10. |
| `maxPdfPages` | `number` | `40` | Longest PDF in pages, 1–500. Each page reserves 4,000 tokens. |
| `maxPerConversation` | `number` | `8` | Files per conversation, 1–50, only with a file store (`createChatHandler({ files })`), and then at least `maxPerMessage`. Files before a compaction don't count. With a file store, `maxPerConversation` × `maxBytes`, Base64-encoded, must stay under 50 MB. |

`images` and `pdf` can't both be `false`. See [Attachments](attachments.md).

### Voice

Absent, dictation is off.

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `model` | `string` | required | An OpenAI transcription model, not empty. askdare never picks one. |
| `maxSeconds` | `number` | `60` | Longest dictation in seconds, 5–300. Recording stops by itself at this point. |

See [Voice input](voice-input.md).

### Security

`security.allowedOrigins` lists the other sites that may embed the chat. The app's own origin is always allowed. The browser enforces the list through the `frame-ancestors` policy of the chat page ([ADR-0004](adr/0004-threat-model.md)).

Each entry must be an origin exactly as a browser writes it:

- `https://`, a host name and, only if it isn't the default, a port: `https://www.example.com`, `https://shop.example.com:8443`.
- `http://` only for `localhost`, `127.0.0.1`, `[::1]` and names that end in `.localhost`.
- No path, no trailing slash, no query and no wildcard (`*`).
- No default port (`:443`) and no capital letters.
- International domain names in their `xn--` form.

The list holds at most 50 origins. Duplicates are dropped. A wrong entry fails with "must be an https origin like https://www.example.com (no path or wildcard; http only for localhost)".

To check that a site may embed the chat, run `npx @boldare/askdare doctor --origin https://www.example.com`.

#### Human check

`security.humanVerifier` asks visitors to pass a human check before a new chat session starts ([ADR-0019](adr/0019-compliance-and-guardrails.md), [ADR-0023](adr/0023-human-check-and-react-budget.md)). It is off when absent, and a bot without it works as before. askdare ships one verifier, for [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/):

```ts
import { defineBot, turnstile } from '@boldare/askdare';

defineBot({
  // …
  security: {
    allowedOrigins,
    // The site key is public; the secret key comes from TURNSTILE_SECRET_KEY.
    humanVerifier: turnstile({ siteKey: '0x4AAAAAAA…' }),
  },
});
```

| `turnstile()` option | Type | Default | Notes |
| --- | --- | --- | --- |
| `siteKey` | `string` | required | The widget's site key from the Cloudflare dashboard. Browsers receive it. |
| `secretKey` | `string` | `process.env.TURNSTILE_SECRET_KEY` | The widget's secret key, read at the first check, so `next build` doesn't need it. Never commit it. |
| `hostnames` | `string[]` | not checked | Host names the challenge may have been solved on, compared with siteverify's `hostname`: your chat route's app, such as `['www.example.com']`. Off by default: the widget's hostname list in the Cloudflare dashboard already limits where it runs, and a proxy that serves the app under another name would be refused. |

How it works:

- When the chat needs a new session (the first message, a stored conversation to load, an upload), it shows the Turnstile widget in the chat (`HumanCheck`, part `human-check`) and waits for its token. In Turnstile's managed mode most visitors only see it for a moment. A page that calls `askdare('identify')` with a token (or `Root` with `identity`) opens the session at once, to find that user's conversation, so signed-in visitors see the check as the chat loads; anonymous visitors see it at their first action.
- Turnstile retries a failed challenge or a network error by itself, every 8 seconds; the chat gives up at the third error and shows `error.humanCheck`.
- `POST /session` sends the token to Cloudflare's siteverify endpoint, after the session rate limit. A token that fails, has expired or was already used answers `unauthorized`, with the text `error.humanCheck`; the next message shows a new challenge.
- The chat renders the widget with the bot's id as Turnstile's `action` (cut to 32 characters), and the server refuses a token whose `action` differs, such as one solved for another bot or another widget on the same site key. Cloudflare's test secret keys return no `action` and the hostname `example.com`, so with them neither the action nor `hostnames` is checked.
- Renewing a live session (an access token at most an hour past its expiry) needs no new check, for **24 hours** after the check was passed. Then, and for sessions that never passed one (such as sessions from before the bot turned the check on), the visitor passes it again and keeps their session. A visitor who comes back later with a stored conversation passes the check again.
- If Cloudflare can't be reached, or rejects the secret key, the session is refused (`upstream_error` or `bot_unavailable`) and `onError` receives it: the check fails closed.
- The iframe's Content Security Policy adds `https://challenges.cloudflare.com` to `script-src` and `frame-src`, for this bot only ([Embedding](embedding.md#what-your-app-sends-back)). The loader on the host page doesn't change.
- A chat inside your page (`Root`, `DefaultChat`) or your own page in the iframe (`embedPath`) runs under your page's policy: allow the same origin there. A headless chat must render `HumanCheck`, or it can't connect; the console says so.
- **Cloudflare's script runs with your app's access.** `api.js` is loaded from `challenges.cloudflare.com` into the chat's document: the iframe, on your app's origin, or your own page for a chat inside it. There it can do what your own scripts can, such as read the conversation on screen and the resume token in storage. Cloudflare changes the script without notice, so it can't carry Subresource Integrity, and askdare loads it without. Turning the check on means trusting Cloudflare with that.

Test it with Cloudflare's [test keys](https://developers.cloudflare.com/turnstile/troubleshooting/testing/), such as the site key `1x00000000000000000000AA` with the secret key `1x0000000000000000000000000000000AA`, which always pass.

To check tokens another way, pass your own object with the `HumanVerifier` type: `challenge` is what the chat renders (only `{ provider: 'turnstile', siteKey }` in 0.5), and `verify(token, { botId, signal })` resolves `true` for a person and `false` for a token that fails. Throw when the check can't run; the session is then refused.

### Your own page in the iframe

By default the widget's iframe shows askdare's own page, which needs nothing from you. With `embedPath`, it shows a page of your app instead, so the widget on other sites can use your own components and [tool cards](react.md#tool-cards) ([ADR-0018](adr/0018-embed-path.md)). The chat route redirects the iframe to that path, with the visitor's language (`lang`, for a bot with `locale: 'auto'`) and the mode (`mode=inline`) in the query; the loader on the embedding site doesn't change. The redirect goes to `embedPath` exactly as you write it, so in an app with `basePath` in `next.config.ts` include that prefix (`/help/askdare/support`).

The page must send the headers askdare's own page sends. `@boldare/askdare/next` gives you both halves:
- `getEmbedConfig({ bots, bot, searchParams })` reads the language and the mode from the page's search parameters and returns the bot's public configuration, its allowed origins and the mode.
- `embedPageHeaders({ bots, bot })` returns the page's headers: `frame-ancestors` with the app and `security.allowedOrigins`, a `Permissions-Policy` that keeps the microphone off unless the bot has voice input, and `Referrer-Policy: strict-origin`. Send them from `proxy.ts`.

The page renders `EmbedRoot` from `@boldare/askdare/embed`. [Embedding: your own page in the iframe](embedding.md#your-own-page-in-the-iframe) walks through it. `npx @boldare/askdare doctor` follows the redirect and checks the page: no login or redirect in front of it, `EmbedRoot` on it, who may frame it and the microphone rule.

### Limits

Limits bound what visitors can cost ([ADR-0004](adr/0004-threat-model.md)). Every limit applies per bot, and every value is a whole number.

| Limit | Default | What it counts | Allowed |
| --- | --- | --- | --- |
| `maxOutputTokens` | `1024`, or a model adapter's own: 4,096 on [`@boldare/askdare-anthropic`](../packages/askdare-anthropic), and 1,024 on a turn's last step | Tokens in one model response | 16–128,000 |
| `maxInputChars` | `4000` | Characters in one visitor message | 1–100,000 |
| `maxSteps` | `5` | Model calls per turn, tool round trips included | 1–20 |
| `turnTimeoutMs` | `120_000` | Milliseconds a whole turn may take. Keep it below the route's `maxDuration`. | 1,000–900,000 |
| `maxTurns` | `50` | Turns per conversation, before the visitor must start a new one | 1–1,000 |
| `messagesPerVisitorPerMinute` | `10` | Messages per visitor per minute | 1–1,000 |
| `messagesPerIpPerMinute` | `30` | Messages per client IP per minute, across visitors | 1–10,000 |
| `sessionsPerIpPerHour` | `30` | New sessions per client IP per hour. Renewals by returning visitors count separately. | 1–10,000 |
| `conversationsPerIpPerHour` | `20` | New conversations per client IP per hour | 1–10,000 |
| `dailyTokens` | `2_000_000` | Input plus output tokens per UTC day, across all visitors. Input read from the prompt cache counts as a tenth of a token. | 1,000 or more |
| `dailyTokensPerIp` | `200_000` | Input plus output tokens per client IP per UTC day, counted like `dailyTokens` | 100 or more |
| `uploadsPerVisitorPerHour` | `20` | File uploads per visitor per hour | 1–1,000 |
| `uploadsPerIpPerHour` | `60` | File uploads per client IP per hour, across visitors | 1–10,000 |
| `uploadsPerDay` | `500` | File uploads per UTC day, across all visitors | 1–1,000,000 |
| `formsPerVisitorPerMinute` | `5` | [Form](forms.md) submissions per visitor per minute | 1–1,000 |
| `formsPerIpPerMinute` | `5` | Form submissions per client IP per minute, across visitors | 1–10,000 |
| `formsPerVisitorPerDay` | `20` | Form submissions per visitor per UTC day | 1–10,000 |
| `formsPerIpPerDay` | `20` | Form submissions per client IP per UTC day, across visitors | 1–100,000 |
| `transcriptionsPerVisitorPerHour` | `30` | Dictations per visitor per hour | 1–1,000 |
| `voiceSecondsPerDay` | `3600` | Seconds of speech transcribed per UTC day, across all visitors | 60 or more |
| `voiceSecondsPerIpPerDay` | `600` | Seconds of speech transcribed per client IP per UTC day | 60 or more |
| `compactAt` | unset | Input tokens of a turn's last model call at which askdare compacts the conversation after the turn. Only with a store that keeps the items; see [Compaction](#compaction). | 20,000–272,000 |
| `remoteCalls.perTurn` | `5` | Remote calls ([`httpTool`](tools.md#calling-your-own-api-with-httptool), MCP) per turn | 0–50 |
| `remoteCalls.perBotPerDay` | `1_000` | Remote calls per UTC day, across all visitors | 0–1,000,000 |
| `remoteCalls.perVisitorPerDay` | `100` | Remote calls per UTC day per visitor (or signed-in user), and the same per client IP | 0–100,000 |

What happens at a limit:

- **Rates** answer `rate_limited`, with a `Retry-After` header. So does `maxTurns`, which asks the visitor to start a new conversation.
- **Token budgets** answer `budget_exceeded` until midnight UTC. Before each model call, askdare reserves an estimate against `dailyTokens`, `dailyTokensPerIp` and the handler's `globalDailyTokens`. The estimate covers the conversation so far, the new message, what the call can write (`maxOutputTokens`, or the provider's default when the bot sets none), attached files and file search results. A bot with tools reserves the next call before each tool round, and answers without tools when a budget can't hold it. When the turn ends, the real usage replaces the estimate: input read from the prompt cache counts as a tenth of a token, close to its price, and everything else, cache writes included, as a whole token. The estimate counts the conversation so far as whole tokens, in case the cache has gone cold. A turn that fails or is cut off keeps the estimate charged.
- **Speech budgets** reserve `voice.maxSeconds` per dictation, then charge the duration OpenAI reports. When one is spent, dictation answers `budget_exceeded` until midnight UTC.
- **`maxInputChars`** rejects a longer message with `invalid_input`.
- **`compactAt`** reserves the compaction's estimate against the same token budgets after the turn, and skips the compaction when they can't hold it.
- **Remote calls** count as each call starts, and a call that then fails stays counted. Past `remoteCalls.perTurn` or a daily count, the call fails without being sent, and the model is told to answer without it; the visitor still gets an answer. When `remoteCalls.perBotPerDay` runs out, `onError` hears it once a day (`budget_exceeded`, without IPs). The console's playground counts like a visitor; `askdare eval` counts against the bot's daily count only. `remoteCalls` is set as an object, and a field you leave out keeps its default: `remoteCalls: { perVisitorPerDay: 20 }`.

A few limits are fixed:

| What | Limit |
| --- | --- |
| Session renewals by a returning visitor | 12 per visitor per hour, 30 for a bot with [`consent`](consent.md#signed-in-visitors) |
| History reads and deletions | 20 per visitor per minute |
| Resumed answers (`POST /resume`) | 30 per visitor per minute |
| Dictations transcribing at once | 2 per client IP and 10 per bot |
| `npx @boldare/askdare doctor` runs | 3 per minute for the whole app |

Per-IP limits depend on reading the client IP correctly. See [`trustProxy`](route-handler.md#trustproxy).

#### Compaction

A conversation in a store that keeps the items, such as `@boldare/askdare-postgres`, is replayed in full on every model call. That costs more the longer it gets, and every token counts against the budgets. With `limits.compactAt` set, askdare compacts it once a turn's last model call reads that many input tokens ([ADR-0029](adr/0029-compaction-for-item-stores.md)):

```ts
defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL!,
  instructions: '…',
  limits: { compactAt: 40_000 },
});
```

- **After the turn, in the background.** Once the answer has streamed and the conversation is free, askdare sends OpenAI one request with the conversation and a `compaction_trigger`. It uses the bot's model, instructions and tools, so it reads the prompt cache the turn just wrote. The visitor never waits for it: it takes a few seconds to about 15. It needs the platform to keep work alive after a response (`after()` on Vercel, which `createChatHandler` uses). If it can't, nothing breaks; the conversation is just not compacted.
- **What is stored.** OpenAI returns one compaction item: an encrypted summary of the conversation that only OpenAI can read. askdare appends it to the conversation and changes nothing else, so history, paging and deletion work as before. The next turns replay from that item instead of from the start.
- **Opaque, and its quality is the model's.** askdare asks for a summary that keeps what visitors said about themselves and their request, what was answered with its sources, and what is still open, whatever your `instructions` say about short answers. It can't read or check the result: names, order numbers and `[id]` citations survived in tests, but a detail can still get lost. If the visitor writes again before the compaction is stored, it is dropped, and a later turn compacts again.
- **A floor that rises.** Each summary covers the one before it, so the conversation's floor grows a little with each compaction. When the first model call after a compaction already reads more than half of `compactAt`, that conversation stops compacting and replays in full from there.
- **Another model family** (for example after you change `model` from one GPT generation to the next) can't read the summary, so it replays the full conversation.
- **Not with `openaiConversations()`**, the default store: OpenAI keeps those conversations, and askdare never compacts them (spikes S5 and S5b). `createChatHandler` warns at startup when a bot sets `compactAt` with it.

What it saves and costs is in [Costs](costs.md#long-conversations-and-compaction). The compaction's usage reaches `onUsage` as its own entry, apart from the turn's.

### Widget

Everything in `widget` is sent to browsers. Never put secrets in it. [Styling](styling.md) covers texts, languages and your own CSS. [Themes](themes.md) covers presets, tokens and variants.

| Field | Type | Default | Rules |
| --- | --- | --- | --- |
| `title` | `string` | `'Assistant'` | 1–80 characters. Shortcut for `texts['header.title']`. |
| `subtitle` | `string` | none | 1–120 characters. Shown under the title. |
| `greeting` | `string` | `'Hi! How can I help?'` | 1–500 characters. Shortcut for `texts['welcome.greeting']`. `**words**` show in bold. |
| `placeholder` | `string` | `'Type your message…'` | 1–120 characters. Shortcut for `texts['composer.placeholder']`. |
| `launcherLabel` | `string` | `'Ask us'` | 1–40 characters. Text on the launcher. Shortcut for `texts['launcher.label']`. |
| `launcherGreeting` | `boolean \| { delaySeconds?: number }` | off | A short greeting next to the closed launcher, after `delaySeconds` (0–600, default 5). Its text is `texts['launcher.greeting']`; the default says it is an AI assistant, and your own should too. `true` uses the default delay. See [Embedding](embedding.md#a-greeting-and-an-unread-badge). |
| `locale` | `string` | `'en'` | `'auto'`, or a BCP 47 tag such as `en` or `pl-PL`. Also the default answer language. `'auto'` uses the language of the embedding page, else the visitor's browser. |
| `texts` | `Partial<Record<TextKey, string>>` | `{}` | Any widget text by its key, 1–300 characters each. |
| `disclosure` | `false \| { privacyUrl?: string }` | shown, no link | The note that visitors talk to an AI. `privacyUrl` is an `https://` URL or a path on your app, such as `/privacy`. `false` hides the note. |
| `starters` | `string[]` | `[]` | Suggested questions on the welcome screen. Up to 4, 1–80 characters each. |
| `feedback` | `boolean` | `true` | 👍/👎 under each answer, with an optional comment after 👎. They show only when `createChatHandler` has [`onFeedback`](route-handler.md#onfeedback); `false` hides them for this bot. |
| `replies` | `'suggest' \| 'off'` | `'off'` | `'suggest'` lets the model offer 2–4 replies under an answer, which visitors click instead of typing ([Reply options](reply-options.md)). It adds the built-in tool `suggest_replies`, so it costs tokens ([Costs](costs.md#reply-options)). Only the server reads it. |
| `avatar` | `string` | none | A path on your app, such as `/avatar.png`, or a PNG, JPEG, WebP or GIF `data:` URL of up to 90,000 base64 characters. |
| `theme` | `PresetName \| ThemeDefinition` | `'aura'` | `'halo'`, `'aura'`, `'sage'`, `'care'`, or a theme from `defineTheme`. |
| `colorScheme` | `'auto' \| 'light' \| 'dark'` | `'auto'` | `'auto'` follows the visitor's system setting. |
| `css` | `string` | none | Your own CSS, up to 50,000 characters. It loads after the theme. |
| `themes` | `Record<string, PresetName \| ThemeDefinition \| { theme, css? }>` | none | Up to 8 more looks a page can switch to, keeping the conversation. Names are 1–32 characters of `a-z`, `0-9` and `-`; `default` is reserved for the bot's own look. A look's `css` (up to 50,000 characters) replaces `css`. See [Themes](themes.md#several-looks-for-one-bot). |
| `times` | `boolean \| 'live' \| 'all' \| { show?, messages?, days?, groupMinutes?, clock? }` | `'live'` | When messages were written ([ADR-0058](adr/0058-message-times.md)). `show`: `'live'` (default) for a live chat's messages from the request on, `'all'` (or `true`) for every message, `false` for none. `messages`: `'group'` (default) for one time under the last message of each group one author wrote within `groupMinutes`, `'each'`, `'hover'` (seen only on hover, focus or a tap) or `false`. `days`: `true` (default) for a separator per day, "Today", "Yesterday" or the date from the browser, unless every message is from today. `groupMinutes`: a whole number from 1 to 60, default 5. `clock`: `'auto'` (default, the visitor's language's clock), `'12h'` or `'24h'`, also for a live chat's lines. A value is the same as `{ show: value }`. `false` keeps the chat as before, with times only on a live chat's lines. An unknown key or a value out of range stops `defineBot`. Times come from the conversation store, so on `openaiConversations()` a reloaded message has no time. See [Styling](styling.md#message-times). |

The text defaults come from the built-in dictionary of the configured language. The table shows the English ones, which `'auto'` also uses. Texts ship in English, Czech, German, Spanish, French, Italian and Polish.

## `createChatHandler`

The options of the route file, with its hooks (`onError`, `onUsage`, `onFeedback`, `onTranscript`), stores and limits, are on their own page: [Route handler](route-handler.md).

## Environment variables

### Read by askdare

| Variable | Read by | Meaning |
| --- | --- | --- |
| `OPENAI_API_KEY` | `createChatHandler`, `npx @boldare/askdare kb sync`, `npx @boldare/askdare doctor` | The OpenAI API key. Default for `openaiApiKey`, and for `openai()` without `apiKey`. Required, unless `provider` gives every bot a provider that doesn't read it and nothing else uses OpenAI, such as `openaiEmbedder()`. |
| `OPENROUTER_API_KEY` | `openRouter()` without `apiKey`, `npx @boldare/askdare doctor` | The [OpenRouter](providers.md) API key. Read on the first request that needs it, whether `openRouter()` is the `provider` or a provider function returns it. `openRouter({ apiKey })` never reads it, even when that key is empty or `undefined`. |
| `CHAT_SECRET` | `createChatHandler`, `npx @boldare/askdare doctor` | Default for `secret`. Required. `doctor` signs its request to your app with it. |
| `CHAT_SECRET_PREVIOUS` | `createChatHandler`, `npx @boldare/askdare doctor` | Former secrets, comma-separated. Default for `previousSecrets`. |
| `IDENTITY_SECRET` | `createChatHandler`, `npx @boldare/askdare doctor` | Default for `identitySecret`. Optional: without it, identity is off. |
| `TURNSTILE_SECRET_KEY` | `turnstile()` | Default for `secretKey`, read at the first human check. Needed only for a bot with `security.humanVerifier: turnstile(…)`. |
| `ADMIN_SECRET` | `createChatHandler` | Signs in to the [admin console](admin.md#3-sign-in) as an `owner` on every bot. At least 32 random characters, different from `CHAT_SECRET` and `IDENTITY_SECRET`. Needed only for `admin.console` without `allow`. Read on the first console request. |
| `ASKDARE_DISABLED` | `createChatHandler` | The kill switch. When it is exactly `true`, every bot answers `bot_unavailable`, and so does the live channel's inbound route. askdare reads it on every request. |
| `KB_VECTOR_STORE_ID` | `npx @boldare/askdare kb sync` | The vector store to sync, unless you pass `--store`. |
| `ASKDARE_MODEL` | `npx @boldare/askdare doctor` | `doctor` reports it when it is missing or empty and your `askdare.config` uses it. The server doesn't read it; your config does. |
| `VERCEL` | `createChatHandler` | Set by Vercel. With `trustProxy: 'auto'`, askdare then reads the client IP the Vercel way. |
| `NODE_ENV` | `createChatHandler`, `defineBot` | Set by Next.js. With `production`, a store that isn't shared logs a warning, and theme contrast warnings are off. With `development`, the chat explains setup errors such as a missing key. |

The CLI reads `.env.local` and `.env`, or the file you pass with `--env-file`.

### Conventions

The library doesn't read these. `npx @boldare/askdare init`, the starter and the demo site use them in `askdare.config.ts` and the route.

| Variable | Used for | Notes |
| --- | --- | --- |
| `ASKDARE_MODEL` | `model: process.env.ASKDARE_MODEL ?? ''` | `init` writes it to `.env.local` (from `--model`). Set it in every environment that builds or runs the app; on Vercel, in Production and Preview. |
| `ASKDARE_INSTRUCTIONS` | `instructions` | Optional. The `init` template uses it in place of its default instructions and keeps the sentence about the reply language. |
| `ASKDARE_GREETING` | `widget.greeting` | Optional. |
| `ASKDARE_TRANSCRIBE_MODEL` | `voice.model` | |
| `ASKDARE_ALLOWED_ORIGINS` | `security.allowedOrigins` | Comma-separated, as in the [example](#example). |
| `KB_VECTOR_STORE_ID` | `knowledge.vectorStoreId` | The first `npx @boldare/askdare kb sync` creates the store and prints its ID. |
| `ASKDARE_GALLERY` | `gallery: process.env.ASKDARE_GALLERY === '1'` | |

### `@boldare/askdare-upstash`

| Variable | Notes |
| --- | --- |
| `UPSTASH_REDIS_REST_URL` | Default for the `url` option of `upstashStore()` and `upstashTurnLog()`. |
| `UPSTASH_REDIS_REST_TOKEN` | Default for the `token` option of `upstashStore()` and `upstashTurnLog()`. |
| `KV_REST_API_URL` | Used when `UPSTASH_REDIS_REST_URL` isn't set. |
| `KV_REST_API_TOKEN` | Used when `UPSTASH_REDIS_REST_TOKEN` isn't set. |

A database from the Vercel Marketplace (Upstash for Redis) sets the `KV_` names in the project. One created in the Upstash console shows the `UPSTASH_` names to copy. The store reads them on first use, not at import.

### `@boldare/askdare-anthropic`

| Variable | Notes |
| --- | --- |
| `ANTHROPIC_API_KEY` | Read by `anthropic()` when no `apiKey` is given, on the first request. Never read when `apiKey` is given, even as `undefined` or empty. |

No other variable of Anthropic's SDK takes effect: not its base URL, custom headers, log level or tracing, and no other credential. See [Claude from Anthropic](providers.md#claude-from-anthropic).

## Where to go next

| To… | Read |
| --- | --- |
| Count limits in your own database, or build a conversation store | [Custom stores](custom-store.md) |
| Set secrets and limits before launch | [Going public](going-public.md) |
| Deploy to Vercel or Heroku | [Deployment](deployment.md) |
| Change texts, language or CSS | [Styling](styling.md) |
| Pick or adjust a theme | [Themes](themes.md) |
| Report costs or trace turns | [Observability](observability.md) |
| Collect ratings of answers | [Answer ratings](feedback.md) |
| Let visitors reach a person | [Handoff to a person](handoff.md) |
| Collect leads with a form | [Forms and leads](forms.md) |
| See usage, cost and conversations | [Admin console and dashboard](admin.md) |
| Put the chat inside a page of your app | [React](react.md) |
