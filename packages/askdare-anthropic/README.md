# @boldare/askdare-anthropic

Bots of [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare) on Claude, straight from Anthropic's Messages API with its official SDK, `@anthropic-ai/sdk`.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-anthropic)

`anthropic()` runs a bot's model calls on Claude behind askdare's model adapter port ([ADR-0047](https://github.com/boldare/askdare/blob/main/docs/adr/0047-native-adapters-and-state.md)): text, tools, reply options, attachments, knowledge, the eval grader, prompt caching, errors, keys and `askdare doctor`. Budgets, tool checks, approvals, handoff, forms, guardrails and the order of stored messages stay askdare's own, as on OpenAI. The port is experimental until 1.0, so a minor release may change it.

The package's tests run against a fake of Anthropic's API built from streams recorded in spike S15. Its live test passed on Claude Sonnet 5.6 on 28 and 29 December 2026: see [Live testing](https://github.com/boldare/askdare/blob/main/docs/live-testing.md#claude-straight-from-anthropic).

## Install

```bash
npm install @boldare/askdare-anthropic
```

## Use

Anthropic's API keeps no conversation, so askdare needs a store of your own. The example uses Postgres: `npm install @boldare/askdare-postgres`, set `DATABASE_URL`, and run `npx askdare-postgres migrate`. To try it on your machine first, use `memoryConversations()` from `@boldare/askdare`. Put the key in `ANTHROPIC_API_KEY`.

For every bot:

```ts
// app/api/chat/[...path]/route.ts
import { anthropic } from '@boldare/askdare-anthropic';
import { postgresConversations } from '@boldare/askdare-postgres';
import { createChatHandler } from '@boldare/askdare/next';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: anthropic(), // ANTHROPIC_API_KEY, read on the first request
});
```

The package names no model. Each bot names its Claude model, and sets its effort:

```ts
defineBot({
  id: 'support',
  model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } },
  instructions: 'You answer questions about our product.',
});
```

For some bots only, or with a key per bot, return the handle from a provider function:

```ts
const handles = new Map<string, ModelProvider>(); // one handle per key

provider: async ({ botId }) => {
  const apiKey = await keyFor(botId); // your own lookup, which throws when there is none
  const handle = handles.get(apiKey) ?? anthropic({ apiKey });
  handles.set(apiKey, handle);
  return handle;
},
```

Return the same handle while the key is the same: each handle has its own client. See [Model providers](https://askdare.vercel.app/docs/providers#a-provider-and-a-key-per-bot).

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `apiKey` | `process.env.ANTHROPIC_API_KEY`, read on the first request | A key given here is the only one used. Given as `undefined` or empty, the bot answers `bot_unavailable`, and no variable is read |
| `baseURL` | `https://api.anthropic.com` | An https URL, or http on this machine, with no user, password or query. `ANTHROPIC_BASE_URL` is never read |
| `models` | none | Settings by model ID. `{ [id]: { replies: 'off' } }` turns reply options off for that model. Otherwise a model asks for them before it answers, which costs one more call on the turns that offer them. `{ [id]: { structuredOutputs: true } }` lets that model grade eval runs (see [Grading eval runs](#grading-eval-runs)). `{ [id]: { refusalFallback: true } }` lets Anthropic retry a refusal of that model on another model (see [Another try after a refusal](#another-try-after-a-refusal)) |

`replies: 'after'` is refused: asked for options after the answer, Sonnet and Opus lost 7 of 10 answers in spike S15. A bad option throws a `TypeError` when `anthropic()` is called, without printing the key.

**It needs a conversation store of your own,** such as `postgresConversations()` from `@boldare/askdare-postgres`. Anthropic's API keeps no conversation, so askdare sends each one whole, and stores Claude's own content beside its items ([ADR-0047](https://github.com/boldare/askdare/blob/main/docs/adr/0047-native-adapters-and-state.md), decision 2).

## Refused at startup

A bot that uses what askdare doesn't offer on Claude is refused when the app starts. With a provider function, it answers `bot_unavailable` from its first message instead, except without a conversation store or with attachments but no `files`: a provider function needs those at startup anyway. Refused:

- no conversation store of your own
- `knowledge.vectorStoreId` and `webSearch`
- `moderation` and `voice`, unless `services` in `createChatHandler` names a provider for them
- `attachments` without `files`
- `limits.compactAt`. Bound conversations with `limits.maxTurns`.
- `eval.serviceTier`
- `eval.grader` on a model without `structuredOutputs: true`
- `model.verbosity`, and an effort Claude doesn't take. `model.reasoning.effort` takes `low`, `medium`, `high`, `xhigh` and `max`.

## What it sends

- **The output limit.** 4,096 tokens per call, thinking included, unless the bot sets `limits.maxOutputTokens`, and 1,024 on a turn's last step. A bot's own limit applies to every call.
- **Budgets** reserve what each call can write. For a bot without a limit of its own, that is 4,096 output tokens, and 1,024 on step `limits.maxSteps`, always a turn's last. When the message ends, the real usage replaces the reservations.
- **Prompt caching** is on, with Anthropic's 5-minute lifetime.
- **`model.reasoning.effort`** goes as Claude's effort. Anthropic's docs advise setting it, since the default is `medium` on some models and `high` on others. More effort spends more output tokens.
- **Claude's reasoning** goes back to Claude only where everything before it is what it was then. Instructions or tools that change between turns cost the reasoning written before the change, and part of the cache.
- **The end user's pseudonym** that OpenAI gets, never an ID or an e-mail.

### When instructions change between turns

Instructions that hold something that changes, such as the date or a stock level, work, but each change drops Claude's earlier reasoning and part of the prompt cache. Outside production, the adapter warns once per handle and model:

```text
[askdare] Anthropic: the instructions of a bot on claude-sonnet-5-6 changed between two turns of a conversation. Claude then loses its earlier reasoning and part of the prompt cache. Put facts that change, such as the date or a stock level, in a tool. This warning shows once, and never in production.
```

The warning holds neither the instructions nor the conversation. Put such facts in a [tool](https://askdare.vercel.app/docs/tools) instead.

`askdare doctor` reads each bot's instructions twice, at least a second apart, and warns when they differ, in production too. Instructions with the time to the second, a random value or a counter show there. A date or a clock in minutes rarely changes between the two reads, so `doctor` can miss it. The adapter's warning outside production is the one that sees every change.

## Attachments

A bot with `attachments` needs `files` in `createChatHandler`, such as `s3Files()` from `@boldare/askdare-s3`. It takes images (PNG, JPEG, WebP and GIF) and PDFs.

- **Every turn sends the bytes inline** from your file store, never to Anthropic's Files API, which isn't eligible for zero data retention and is visible to the whole workspace. While the 5-minute prompt cache holds them, later turns read them at the cache price.
- **Budgets reserve** 3,100 tokens per image and 4,000 per PDF page. Those are OpenAI's measurements, and the budget settles on real usage when the message ends.
- **Anthropic's limits per request,** as ADR-0047 read them on 2026-12-24: 128 MB, and 600 PDF pages, or 100 on a model whose context window is under a million tokens. askdare keeps a conversation's files under 50 MB on every provider, so only the pages need your attention. Every turn sends every file of the conversation, so keep `maxPdfPages × maxPerConversation` within the page limit. The defaults, 40 × 8, stay under 600 but not under 100.
- **A file Claude can't read** answers "This message cannot be processed.", and later turns leave that message and its file out, when the error comes on the turn's first call. That holds for the three error codes Anthropic gives for it: an image too large, a PDF with too much text, and a file it can't process. A conversation too long for the model answers "This conversation is too long. Please start a new one.", and other 400s answer `bot_unavailable`. The SDK names no code for too many PDF pages, so keep within the limit above.

See [Attachments](https://askdare.vercel.app/docs/attachments#in-your-own-storage).

## Knowledge

`knowledge.index` works as on OpenAI: Claude searches your own index with `search_knowledge`, and cites with askdare's markers. The markers live in the stored text, so sources survive a reload and a change of provider. `knowledge.vectorStoreId` is refused, since OpenAI's `file_search` searches it.

Each search query goes to the embedder's provider, such as OpenAI with `openaiEmbedder()`. A site that wants no OpenAI at all writes its own `Embedder`. See [Your own index](https://askdare.vercel.app/docs/knowledge-base#your-own-index).

## Grading eval runs

`eval.grader` runs on Claude with its structured outputs, on a model you mark `structuredOutputs: true`:

```ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: anthropic({ models: { 'claude-sonnet-5-6': { structuredOutputs: true } } }),
  eval: { grader: { model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } } } },
});
```

Mark only models whose structured outputs you checked. `eval.grader` on a model without the mark is refused at startup, or the bot answers `bot_unavailable` when a provider function returns the handle. An answer that breaks the schema is reported as not graded, never as a pass. The grader's tokens are reported like any others, with no charged cost. See [Eval](https://askdare.vercel.app/docs/eval).

## Another try after a refusal

```ts
provider: anthropic({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } }),
```

When that model declines, Anthropic can retry on the model it recommends for the refusal. This is a beta of Anthropic's API, and askdare hasn't run it live. It is off by default.

- **Another model answers,** possibly an older or smaller one. The visitor gets one answer: text streamed before the handover stays, and the other model goes on from it. A call the declining model began never runs. When the other model declines too, the turn ends as any refusal does.
- **Not every model has a fallback.** Haiku 5.5 has none, and `askdare doctor` finds that. Opus 5.6 and Sonnet 5.6 never retry a refusal in the categories `general_harms` and `reasoning_extraction`.
- **Each attempt has its own output limit and is billed at its own model's price.** The budget's reservation before a call covers one attempt. The budget settles on the real usage of every attempt when the message ends.
- **For about an hour,** Anthropic sends the conversation's later turns straight to the model that answered, and reports name that model.
- **askdare's notes go to Claude as `system` messages.** Anthropic's docs say the fallback model must take those, and don't say what happens when it doesn't. A site whose turns fail after a refusal turns the option off.
- **Turning it off later** keeps stored conversations working. Later requests send what the handed-over answers said, without Claude's own content, so they lose only reasoning, never what was said.

## Keys

- **The key lives in the handle's closure.** Printing the handle shows none, and neither does anything askdare logs or reports.
- **It reads `ANTHROPIC_API_KEY` only when no `apiKey` is given,** and honours none of the SDK's other variables: not its base URL, custom headers, log level or tracing, and no other credential. A key in code is the SDK client's only credential.
- **Only known headers go out:** the SDK's own, the API version the SDK was built for, and last the key's `Authorization` header. For a model with `refusalFallback`, its Messages requests and `doctor`'s read of the model add one beta header, `anthropic-beta: server-side-fallback-2026-07-01`. No other beta ever goes out. None comes from `ANTHROPIC_CUSTOM_HEADERS`, whatever names it holds. A request to another address than `baseURL` never leaves, and redirects aren't followed.

## Errors

| What happened | What the visitor gets |
| --- | --- |
| A bad key, an unknown model, an account without credits, a spend limit, a request Anthropic refuses (400), 402, 403, a redirect | `bot_unavailable`, and the log says what to check |
| A conversation too long for the model | "This conversation is too long. Please start a new one." |
| Rate limits, overload (529), server errors, a broken connection | `upstream_error`, with `Retry-After` when Anthropic gives one |
| Claude declines | The usual text for `content_filter`. No call of that answer runs, and later requests leave the declined turn out. With `refusalFallback`, another model may take over and answer, and then only its own refusal ends the turn this way |
| A model without a fallback, with `refusalFallback` (400) | `bot_unavailable`, and the log says to remove `refusalFallback` for that model |
| Claude can't read a file the visitor attached (an image too large, a PDF with too much text, a file it can't process) | "This message cannot be processed." Later requests leave that message and its file out |
| An empty answer | `upstream_error` |

Errors are logged with their kind, status, code and request ID, never with Anthropic's message, which can quote the request. The SDK retries rate limits, server errors and broken connections twice, as askdare's OpenAI client does. When Claude's prefix check refuses a request anyway, the adapter sends it once more without the earlier turns' reasoning and logs one line without content. The answer to that call keeps the reasoning out of later requests.

## `askdare doctor`

`npx @boldare/askdare doctor` checks each bot on Claude with free requests: the key and the model through the models endpoint, then one token count with a `system` message in it. The second request finds an account without credits, which the models endpoint misses, and a model that refuses `system` messages. Another check reads the bot's instructions twice, at least a second apart, and warns when they differ (see [When instructions change between turns](#when-instructions-change-between-turns)). No check names the key or quotes Anthropic or the instructions.

For a model with `refusalFallback`, the models request carries the beta, and one more check says whether the model has a fallback after a refusal: it fails when Anthropic lists none, and warns when Anthropic doesn't say. It never names the fallback models. The token count stays as it is, since token counting takes no fallback.

## Cost

Anthropic returns tokens, not a price, so askdare reports no charged cost for Claude. For the cost in the [admin dashboard](https://askdare.vercel.app/docs/admin), set `prices` for each model, with `cachedInput` and `cacheWrite`: Claude charges more for writing to the prompt cache than for plain input. See [Costs](https://askdare.vercel.app/docs/costs).

With `refusalFallback`, each attempt is billed at its own model's price. A turn where another model took over reports `usage` as the sum of every attempt and `usageByModel` with each model's part. The admin stores askdare ships add each part to its model's row, so the dashboard prices it at that model. Set `prices` for the models Anthropic may fall back to as well.

## Where the data goes

Anthropic's API has no EU region: inference runs worldwide or in the US, and data at rest stays in the US. With `refusalFallback`, another Claude model may answer, under that model's own data retention. For a site that must keep processing in the EU, see [Keeping chat data in the EU](https://askdare.vercel.app/docs/recipe-eu#anthropic-directly).
