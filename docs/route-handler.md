# Route handler reference

Everything `createChatHandler` takes, in the route file (`app/api/chat/[...path]/route.ts`): secrets, stores, limits across bots, and the hooks that report errors, usage, ratings and transcripts. Each bot has its own options in `askdare.config.ts`: see [Configuration](configuration.md).

## `createChatHandler`

`createChatHandler(options: ChatHandlerOptions): ChatHandlers` returns `GET`, `POST` and `DELETE` for the catch-all route, and `sweep()` for your scheduled job ([Own your data](own-your-data.md#8-sweep-old-conversations)). Its types are exported from `@boldare/askdare/next`: `ChatHandlerOptions`, `ChatHandlerLimitsOptions`, `ChatHandlerResumeOptions`, `ChatHandlerFilesOptions`, `ChatHandlerServicesOptions`, `ChatHandlerFallback`, `ChatHandlerAdminOptions`, `ChatHandlerAdminConsoleOptions`, `ChatHandlerAdminConsoleLiveOptions`, `ChatHandlerAdminConsoleLiveSettingsOptions`, `MessageTimes`, `ChatErrorReport`, `ChatUsageReport`, `ChatTokenUsage`, `ChatToolCallReport`, `ChatFeedbackReport`, `ChatTranscriptReport`, `ChatTranscriptCitation`, `ChatHandoffReport`, `ChatHandoffMessage`, `ChatLeadReport`, `LiveChannel`, `LiveEvent`, `LiveEndReason`, `ChatSweepOptions`, `ChatSweepResult`, `TrustProxy`, `ChatHandlers` and `RouteHandler`. `openaiConversations`, `importOnReturn`, `openai`, `webhookHandoff` and `emailHandoff` come from there too, with their option types (`ImportOnReturnOptions` for `importOnReturn`).

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `bots` | `readonly BotHandle[]` | required | At least one bot from `defineBot`. IDs must be unique. |
| `basePath` | `string` | `'/api/chat'` | Path of the catch-all route. One or more segments of letters, digits, `.`, `_`, `~` or `-`, each after a `/`. No trailing slash. |
| `openaiApiKey` | `string` | `process.env.OPENAI_API_KEY` | The OpenAI API key. |
| `provider` | `ModelProvider \| ((context: { botId }) => ModelProvider \| Promise<ModelProvider>)` | OpenAI | The model provider the bots run on: `openRouter()` or `openai({ apiKey, baseURL })` from `@boldare/askdare/next`, `anthropic()` from `@boldare/askdare-anthropic` for [Claude from Anthropic](providers.md#claude-from-anthropic), `modelProvider(adapter)` from `@boldare/askdare` for an [adapter of your own](providers.md#an-adapter-of-your-own-experimental) (experimental), or a function that picks one for each bot from its ID, for each operation ([A provider and a key per bot](providers.md#a-provider-and-a-key-per-bot)). Needs a `conversations` store that keeps items, and refuses bots that use what the provider lacks: at startup, or with a function as `bot_unavailable` when the bot first gets that provider. With a function or `openai()`, bots with attachments need `files`. Not together with `openaiApiKey`. On OpenRouter, use a model from the [verified list](providers.md#verified-models). |
| `services` | `ChatHandlerServicesOptions` | none | Who transcribes dictations and who moderates texts: `{ transcription?, moderation? }`, each `openai({ apiKey })` or a function that returns one for each bot, with the rules of a `provider` function. `services.transcription` serves every bot with `voice`, and `services.moderation` every bot with `moderation`, whatever their provider. Without an entry, a bot's own provider serves, and a bot on a provider without the service is refused: `OPENAI_API_KEY` alone is never enough. See [Voice and moderation from OpenAI](providers.md#voice-and-moderation-from-openai). |
| `fallback` | `(context: { botId }) => ChatHandlerFallback \| undefined \| Promise<ChatHandlerFallback \| undefined>` | off | Another model for a bot, `{ provider, model }`, which answers the rest of a turn when the bot's own model fails for a while: only when the turn's first model call failed with what its provider calls temporary, such as a rate limit, a server error or a lost connection, before anything reached the visitor and before any tool ran. `undefined` means the bot has none. `provider` is anything `provider` takes, and `model` what `defineBot` takes, without the bot's own settings. Needs a `conversations` store that keeps items, and `files` for bots with attachments. The conversation goes to that provider. See [A fallback model](providers.md#a-fallback-model). |
| `secret` | `string` | `process.env.CHAT_SECRET` | Encrypts session tokens and attachment handles. At least 32 characters, with at least 12 different ones. Use `openssl rand -base64 32`. |
| `previousSecrets` | `readonly string[]` | `process.env.CHAT_SECRET_PREVIOUS`, split at commas | Former secrets that still verify tokens during a rotation. Each follows the same rule as `secret`. See [Rotating the chat secret](going-public.md#rotating-the-chat-secret). |
| `identitySecret` | `string` | `process.env.IDENTITY_SECRET` | Checks identity tokens from your site's backend. Same rule as `secret`, and it must differ from it. Without one, identity is off. See [Signed-in visitors](identity.md). |
| `limits` | `ChatHandlerLimitsOptions` | see [Handler limits](#handler-limits) | The counter store, the client IP and a budget across bots. |
| `conversations` | `ConversationStore` | `openaiConversations()` | Where conversations are stored. The default keeps them at OpenAI, with the handler's `openaiApiKey`. `openaiConversations({ apiKey, baseURL })` takes its own key, and its own address (https, or http on this machine). A store that keeps the items itself, such as `memoryConversations()` or `@boldare/askdare-postgres`, runs each turn statelessly (`store: false`). `importOnReturn({ from, to, index })` wraps such a store and copies a returning visitor's conversation from OpenAI the first time it is read ([Own your data](own-your-data.md#bring-existing-conversations-along)). See [Custom stores](custom-store.md#conversation-store). |
| `files` | `ChatHandlerFilesOptions` | off | Visitors' attachments in your own storage instead of OpenAI Files: `{ store, retentionDays? }`, such as `{ store: s3Files({ … }) }` from `@boldare/askdare-s3`, or `memoryFiles()` for tests. Each turn sends the files inline. Needs a `conversations` store that keeps items; refused with `openaiConversations()`. `retentionDays` (default 30, 1–400) is how long `sweep()` keeps a file. See [Attachments](attachments.md#in-your-own-storage). |
| `resume` | `ChatHandlerResumeOptions` | in memory, per process | Where answers being written are kept for a few minutes, so a visitor whose connection drops can resume one. See [`resume`](#resume). |
| `onError` | `(report: ChatErrorReport) => void \| Promise<void>` | one `console.error` line | Your error reporting. See [`onError`](#onerror). |
| `onUsage` | `(report: ChatUsageReport) => void \| Promise<void>` | none | Each turn's tokens, timings and tool calls, for cost tracking and tracing. See [`onUsage`](#onusage). |
| `onFeedback` | `(report: ChatFeedbackReport) => void \| Promise<void>` | none | Visitors' ratings of answers. Without it or an [admin store](#admin), answers can't be rated. See [`onFeedback`](#onfeedback). |
| `onTranscript` | `(report: ChatTranscriptReport) => void \| Promise<void>` | none | Each finished turn's message and answer, to keep your own transcripts. The only hook with message content. See [`onTranscript`](#ontranscript). |
| `onHandoff` | `(report: ChatHandoffReport) => void \| Promise<void>` | none | Receives each request for a person, such as `webhookHandoff()` or `emailHandoff()`. Awaited, with 10 seconds: a throw means the request failed. Required when a bot has `handoff`, unless a `liveChannel` takes its requests, or `admin.console.live` does for a bot with `handoff.live`. See [Handoff to a person](handoff.md#where-requests-go). |
| `liveChannel` | `LiveChannel` | none | Where live chats happen, such as a Slack channel. A bot with `handoff.live` needs this or [`admin.console.live`](#admin); a bot without it uses `onHandoff` when set, and this channel's one-way post otherwise. Its vendor calls `POST <basePath>/handoff/<name>`, which only the channel's `receive` authenticates. See [Live chat](handoff.md#live-chat). |
| `onLead` | `(report: ChatLeadReport) => void \| Promise<void>` | none | Receives the values of each sent form, after the response. Required when a bot offers forms to the model. See [Forms and leads](forms.md#what-onlead-receives). |
| `admin` | `ChatHandlerAdminOptions` | off | The admin store and the console. See [`admin`](#admin). |
| `eval` | `EvalOptions` | off | Turns on `POST <basePath>/eval` for regression tests of the answers, run by holders of `CHAT_SECRET`. See [Testing answers](eval.md). |
| `gallery` | `boolean` | `false` | Serves the state gallery. See [`gallery`](#gallery). |

A wrong `basePath`, a duplicate bot ID, an empty `bots` list, an unsupported conversation store, `files` with `openaiConversations()` or with a bot whose `attachments.maxPerConversation` × `maxBytes` passes 50 MB once Base64-encoded, a bot with `handoff` but nowhere for its requests to go, a bot with `handoff.live` but neither `liveChannel` nor `admin.console.live`, a `liveChannel` whose `name` isn't 1–32 lowercase letters, digits or dashes, a bot whose forms the model may show but no `onLead`, `services` that is one provider for all, isn't an object or has a key other than `transcription` and `moderation`, or an entry of it that is neither `openai()` nor a function, a `fallback` that isn't a function, a `fallback` without a `conversations` store that keeps items, or a `fallback` with a bot that has `attachments` but no `files` throws a `TypeError` when the route loads. A missing key or a missing or weak secret doesn't stop the route from loading. Instead, requests that need it answer `bot_unavailable`, and `onError` receives the reason. In development (`next dev`), the chat itself says what to fix.

## Handler limits

`limits` in `createChatHandler` applies to every bot of the handler.

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `store` | `RateLimitStore` | in memory, per process | Counter storage for rate limits and budgets. With more than one instance, use a shared store such as `@boldare/askdare-upstash`. See [Custom stores](custom-store.md#rate-limit-store). |
| `trustProxy` | `'auto' \| 'vercel' \| 'heroku' \| number` | `'auto'` | How to read the client IP behind your proxy. |
| `globalDailyTokens` | `number` | unlimited | Input plus output tokens per UTC day, across all bots of this handler, counted like `dailyTokens`. Reaching it answers `budget_exceeded`. |
| `requireSharedStore` | `boolean` | `false` | `true` makes `createChatHandler` throw as the route loads unless `store` is shared (`shared: true`), instead of only warning in production. For example `process.env.NODE_ENV === 'production'`, so development keeps the in-memory store. Note that `next build` loads the route with `NODE_ENV=production`. |

## `resume`

When a visitor's connection drops in the middle of an answer, the answer goes on being written on the server, and the chat can pick it up where it stopped instead of losing it ([ADR-0027](adr/0027-stream-resume.md)). For that, every answer's events also go to a turn log while it streams.

```ts
import { upstashTurnLog } from '@boldare/askdare-upstash';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  resume: { log: upstashTurnLog() },
});
```

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `log` | `TurnEventLog` | `memoryTurnLog()` | Where answers' events are kept. The default keeps them in the server's memory, so an answer resumes only when the reconnect reaches the same instance; otherwise the chat reloads the conversation, as it does without resume. With several instances, use `upstashTurnLog()` from `@boldare/askdare-upstash`, or your own log (see [Custom stores](custom-store.md#turn-event-log)). |

- **How long:** each answer's events are kept for the bot's `turnTimeoutMs` plus one minute after its last event, then they are gone. See [Privacy](privacy.md#turn-log).
- **What it costs:** a few writes per answer, batched every 100 ms or 20 events, never one per word.
- **Where it works:** the answer has to keep running after its response closed. askdare keeps it alive with Next.js `after()`, so this works where a turn already outlives a visitor who leaves. See [Deployment](deployment.md#resuming-answers).
- `memoryTurnLog()` and the `TurnEventLog` type come from `@boldare/askdare`; `turnEventLogContract` from `@boldare/askdare/testing` checks your own log.

## `trustProxy`

| Value | Client IP taken from |
| --- | --- |
| `'auto'` | Same as `'vercel'` when the `VERCEL` environment variable is set. Otherwise one trusted proxy, like `'heroku'`. |
| `'vercel'` | The `x-real-ip` header, else the first entry of `x-forwarded-for`. Vercel overwrites both. |
| `'heroku'` | The last entry of `x-forwarded-for`, which Heroku's router appends. Entries to its left may be spoofed. |
| a number `n` | The `n`-th entry from the right of `x-forwarded-for`, for `n` trusted proxies. Values below 1 count as 1. |

- IPv6 addresses count per /64 network.
- Without a usable address, the request counts as `unknown`, and all such requests share the per-IP limits.
- Never expose `next start` without a proxy in front. Clients then choose their own IP.

See [Deployment](deployment.md#behind-another-proxy-or-cdn) for setups with a CDN.

## `onError`

`onError` receives server errors (status 500 and up), any error that ends an answer while it streams, the failure of a bot's own model in a turn that then moved to its [fallback model](providers.md#a-fallback-model), once a day a `budget_exceeded` report when a bot's or the global budget runs out (never a single visitor's), and an `internal_error` when [`onTranscript`](#ontranscript) throws. Use it for your monitoring. It never receives message contents or API keys. It may be async: askdare keeps the function alive until it finishes, and anything it throws is logged by its error's name and never reaches the request.

```ts
import * as Sentry from '@sentry/nextjs';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onError: ({ code, message, cause }) => {
    Sentry.captureException(cause ?? new Error(message), { tags: { askdare: code } });
  },
});
```

Without `onError`, askdare logs one `console.error` line with the code, what went wrong and a pointer to the troubleshooting guide.

`ChatErrorReport`:

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | string union | The stable code the widget also receives. See the list below. |
| `message` | `string` | What went wrong, for you: a missing key, a model the project can't use. Never shown to visitors. |
| `cause` | `unknown` | The underlying error, with any API key cut down to its prefix. Optional. |

`code` is one of `invalid_input`, `unauthorized`, `session_expired`, `not_found`, `rate_limited`, `budget_exceeded`, `bot_unavailable`, `content_blocked`, `timeout`, `upstream_error` or `internal_error`. The codes at status 500 and up are `internal_error` (500), `upstream_error` (502), `bot_unavailable` (503) and `timeout` (504). [Protocol](protocol.md#error-codes) explains each one.

## `onUsage`

`onUsage` is called once per chat turn, after the answer has streamed, including turns that failed. It receives the tokens the turn used, how long it took and which tools it called, for cost tracking, dashboards and tracing (ADR-0012). It holds counters and pseudonyms only: never message text, tool arguments or results, IP addresses or raw IDs.

```ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onUsage: async ({ bot, model, usage, durationMs }) => {
    await metrics.record('chat.turn', { bot, model, ...usage, durationMs });
  },
});
```

It may be async. askdare calls it after the stream has closed, so it never delays an answer, keeps the function alive until it finishes, and logs anything it throws by its error's name. For OpenTelemetry spans, pass `otelUsage()` from `@boldare/askdare-otel`; see [Observability](observability.md).

`ChatUsageReport`:

| Field | Type | Meaning |
| --- | --- | --- |
| `bot` | `string` | The bot's ID. |
| `version` | `string` | The [prompt version](configuration.md#prompt-versions) that answered: the bot's `version` (`default` unless named), or the one its experiment gave the conversation. |
| `source` | `'chat' \| 'console' \| 'eval'` | Who ran the turn: a visitor's chat, the console's [playground](admin.md), or [`askdare eval`](eval.md). |
| `model` | `string` | The model that answered, as its provider reports it, also when another model took over after a refusal (`refusalFallback` in [`@boldare/askdare-anthropic`](https://github.com/boldare/askdare/tree/main/packages/askdare-anthropic#another-try-after-a-refusal)), and the fallback's after a move. When none answered, the bot's model, or the fallback's after a move. |
| `fallbackFrom` | `{ model: string; provider: string } \| undefined` | Set when the bot's own model failed for a while on the turn's first call, and the turn moved to its [fallback model](providers.md#a-fallback-model): the bot's model, and its provider, `openai` or the profile's or adapter's ID. |
| `conversation` | `string \| undefined` | A pseudonym (HMAC) of the conversation, the same for every turn of it. Undefined when none was created. |
| `visitor` | `string` | A pseudonym (HMAC) of the signed-in user's ID, or of the visitor's when nobody is signed in: the same value OpenAI gets as `safety_identifier`, and Anthropic as `metadata.user_id`. |
| `startedAt` | `number` | When the turn started, in epoch milliseconds. |
| `durationMs` | `number` | From the request to the end of the answer. |
| `outcome` | `'completed' \| 'stopped' \| 'failed'` | `stopped` when the turn was aborted before it could answer. |
| `finishReason` | `string` | Why the answer ended: `completed`, `max_steps`, `max_output_tokens` or `content_filter`. Absent when it failed. |
| `errorCode` | `string` | The stable error code (see [`onError`](#onerror)), when it failed. |
| `usage` | `ChatTokenUsage` | `inputTokens`, `cachedInputTokens`, `cacheWriteTokens`, `outputTokens` and `reasoningTokens`, summed over the turn's model calls. Cached and cache-write tokens are part of the input; reasoning tokens are part of the output. A call that another model took over counts every attempt. |
| `usageByModel` | `{ model, usage }[] \| undefined` | Each model's part of `usage`, when more than one model ran in the turn, such as a model that declined and the one that took over. The parts sum to `usage`. Price each part at its own model. Absent when one model ran. |
| `steps` | `number` | Model calls in the turn: one, plus one after each round of tool calls. |
| `tools` | `ChatToolCallReport[]` | One per tool call: `name`, `startedAt`, `durationMs`, `outcome` (`ok`, `error` or `timeout`), `kind` (`function`, `http`, `mcp` or `web_search`) and, for `http`, the server's `status` code when it answered. Never the arguments, the result, a URL or headers. |
| `costUsd` | `number \| undefined` | What the model provider says it charged for the turn, in US dollars, apart from a compaction's and the checks'. Only on [OpenRouter](providers.md#costs), and only when every model call of the turn reported it, so never after a move to a fallback model. |
| `compaction` | `ChatCompactionReport \| undefined` | Only when the turn made a [compaction](configuration.md#compaction) due: its `usage` (as above, apart from the turn's), `durationMs`, and `outcome`: `compacted`; `conflict` (the visitor wrote again first, so it was dropped); `skipped` (a budget couldn't hold it, or the conversation stopped compacting); or `failed`. The report then comes once the compaction has ended. |
| `checks` | `ChatCheckReport[] \| undefined` | One entry per model check of the turn's answer: its `kind`, `outcome`, `by` (`rules` or `model`), `topics`, the `model` that checked, its `usage` and `durationMs`. Their usage is apart from `usage`, `usageByModel` and `costUsd`, like a compaction's. Never the answer, an amount, a matched word or the model's reasoning. No setting turns a check on yet, so it is absent. |

The pseudonyms change when `CHAT_SECRET` rotates. A turn that fails mid-stream reports the usage askdare saw, which can be less than what OpenAI bills; [Costs](costs.md) explains the difference.

## `onFeedback`

With `onFeedback`, visitors can rate each answer 👍 or 👎, add a comment after 👎, and take a rating back. askdare stores no ratings: it hands each one to this function, after the response, so you can keep them where you keep other data.

```ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onFeedback: async ({ bot, rating, comment, conversationId, itemId }) => {
    await db.insert(ratings).values({ bot, rating, comment, conversationId, itemId });
  },
});
```

It may be async, like `onUsage`, and nothing it throws reaches the chat. A bot hides the buttons with `widget.feedback: false`. What visitors see, and how a 👎 and its comment arrive, is in [Answer ratings](feedback.md).

`ChatFeedbackReport`:

| Field | Type | Meaning |
| --- | --- | --- |
| `bot` | `string` | The bot's ID. |
| `rating` | `'up' \| 'down' \| null` | `null` when the visitor took their rating back. |
| `comment` | `string` | What the visitor wrote, up to 500 characters. Absent when they wrote nothing or took the rating back. Treat it as personal data. |
| `visitor` | `string` | The same pseudonym `onUsage` reports, so ratings and costs line up. |
| `identity` | `VisitorIdentity` | The signed-in user, verified ([Signed-in visitors](identity.md)). Absent for anonymous visitors. |
| `conversationId` | `string` | The OpenAI conversation, for your own review of it, e.g. with `openai.conversations.items.list`. Never sent to the browser. |
| `itemId` | `string` | The OpenAI ID of the rated answer within that conversation. |

A visitor can rate only answers in their own conversations: each answer carries an encrypted handle bound to the visitor, or to the signed-in user, and the bot. Ratings are limited to 20 per minute per visitor.

## `onTranscript`

`onTranscript` hands you each turn as the visitor saw it, so you can keep your own transcripts: for review, export, analysis or a retention policy of your own ([ADR-0016](adr/0016-admin.md)). It works with every conversation store. It is off unless you set it, and it is the only hook that receives message content.

```ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  onTranscript: async ({ bot, visitor, conversationId, itemId, startedAt, input, answer, check }) => {
    await db.insert(transcripts).values({
      bot,
      visitor,
      conversationId,
      itemId,
      at: new Date(startedAt),
      input,
      answer,
      check,
    });
  },
});
```

**When it runs.** Once per turn whose answer finished, after the answer has streamed and the stream has closed, so it never delays an answer. askdare keeps the function alive until it finishes (Next.js `after`). A slow hook doesn't hold the conversation either: the visitor can send the next message while it runs. It isn't called for a message that `onInput` or moderation blocked, or for a turn that failed or stopped before its answer finished (`onUsage` still reports those). An answer that output checks withheld is reported, without its text. A visitor who closes the chat mid-answer still gets a transcript: the answer is finished and stored in the conversation all the same.

**What it receives.** What the visitor sent and what they saw, never more:

- the message **after** `onInput`: when the hook redacts it, you get the redacted text, the same text the model and the conversation got;
- the answer **after** output checks ([Guardrails](guardrails.md)): the replacement when `onOutput` replaced it, nothing for a withheld answer;
- not the instructions, page context, file names or contents, tool calls, tool results, reasoning, reply options or tool cards.

**When it throws.** Nothing it throws reaches the chat, and the other hooks still run. askdare reports the failure to `onError` as an `internal_error` whose message names only the error's class, such as `The onTranscript hook failed: Error.`, never its message, because an error from a database insert can quote the values it was given. Without `onError`, that is one `console.error` line. The transcript of that turn is lost, so catch errors inside the hook when you need to retry or know more.

**Personal data.** A transcript is what the visitor typed, so it can hold anything: names, addresses, health details. askdare doesn't store it; you do. Cover it in your privacy notice and keep it no longer than you need. A visitor who starts a new conversation deletes the old one from the conversation store, but askdare calls no hook when that happens, so your transcript outlives it: set a retention period, and keep transcripts by `conversationId` and `visitor` so you can find and delete them when someone asks. See [Privacy](privacy.md#transcripts).

`ChatTranscriptReport`:

| Field | Type | Meaning |
| --- | --- | --- |
| `bot` | `string` | The bot's ID. |
| `visitor` | `string` | The same pseudonym `onUsage` and `onFeedback` report, so transcripts, costs and ratings line up. |
| `identity` | `VisitorIdentity` | The signed-in user, verified ([Signed-in visitors](identity.md)). Absent for anonymous visitors. |
| `conversationId` | `string` | The conversation in your conversation store: the same ID `onFeedback` gets. Never sent to the browser. |
| `itemId` | `string` | The answer's ID in the conversation, the `itemId` `onFeedback` gets when the visitor rates it. Absent for a replaced or withheld answer, and when the store reported none. |
| `startedAt` | `number` | When the turn started, in epoch milliseconds: the same value as in its `onUsage` report. |
| `model` | `string` | The model that answered, as in `onUsage`. |
| `input` | `string` | What the visitor sent, after `onInput`. Empty when they sent only files. |
| `attachments` | `number` | How many files the visitor attached. |
| `answer` | `string \| undefined` | The answer the visitor saw, with its `[n]` source markers. The replacement when output checks replaced it; `undefined` when they withheld it. |
| `ai` | `boolean` | Whether `answer` has text the model wrote, one that `onOutput` redacted included: `false` for a withheld answer or one without text. It states the fact even with [`transparency.marking: false`](configuration.md#transparency). |
| `citations` | `ChatTranscriptCitation[]` | The sources shown with the answer: `index` (the `[n]` marker), `title` and `url` when there is one. Empty for a withheld answer. |
| `check` | `'allowed' \| 'replaced' \| 'withheld'` | What output checks decided. Absent for bots without them. |
| `reason` | `string` | Why the answer ended: `completed`, `max_steps`, `max_output_tokens` or `content_filter`. |

## `admin`

`admin` turns on the admin store and the console ([Admin console and dashboard](admin.md), [ADR-0032](adr/0032-admin-store.md)).

| Option | Type | Default | Notes |
| --- | --- | --- | --- |
| `store` | `AdminStore` | none | Where askdare writes each turn's counters and ratings, and deletes them with their conversation: `postgresAdminStore()`, `upstashAdminStore()` or `memoryAdminStore()`. With it, answers can be rated without `onFeedback`. |
| `transcripts` | `boolean` | `false` | Also keep each turn's message and answer in the store. Personal data. Needs `store`. |
| `retentionDays` | `number` | `30` | Days records are kept, 1 to 400, applied by `sweep()`. |
| `console.allow` | `readonly string[]` or a map of users to a role or `{ role, bots }` | none | Users who may sign in to the console with an identity token (audience `askdare:admin`, signed with `IDENTITY_SECRET`), with their [role](admin.md#roles) (`viewer`, `reviewer`, `developer` or `owner`) and, optionally, the bots they see. A list makes each a `developer` on every bot. |
| `console.dashboard` | `AdminDashboard` | none | `adminDashboard()` from `@boldare/askdare-admin`. Needs `store`. |
| `console.live` | `boolean \| ChatHandlerAdminConsoleLiveOptions` | `false` | Live chat answered in the console ([ADR-0055](adr/0055-live-chat-from-the-console.md)). Needs a `store` with `liveChats`, which askdare's own stores have. See [its options](handoff.md#the-consoles-options). |
| `console.times` | `boolean \| 'live' \| 'all' \| MessageTimes` | `'all'` | When messages were written, in the console's conversations. Takes what [`widget.times`](configuration.md) takes. |

`console: {}` turns the console on at `<basePath>/admin`; it then needs `ADMIN_SECRET` or `allow`. `transcripts` or `dashboard` without `store` throws when the route loads.

## `gallery`

`gallery: true` serves the state gallery. `<basePath>/embed/<bot>?gallery=<state>&preset=<preset>&scheme=<scheme>` then renders a fixed state of the widget without calling the model.

| Parameter | Values |
| --- | --- |
| `gallery` | `welcome`, `conversation`, `streaming`, `attachments`, `error`, `listening` |
| `preset` | `halo`, `aura`, `sage`, `care` |
| `scheme` | `auto`, `light`, `dark` |

It is for development and visual tests. Leave it off in production: `npx @boldare/askdare doctor` warns when it is on there.

## The route file

The route needs one setting outside `createChatHandler`:

```ts
export const maxDuration = 300;
```

It must be a literal in the route file. It is the longest a streamed answer may take, so keep it above every bot's `limits.turnTimeoutMs`.
