# Model providers

askdare runs on OpenAI unless you say otherwise. From 0.9, a chat handler can run its bots through [OpenRouter](https://openrouter.ai) instead, which serves models of many companies behind one API and one key ([ADR-0042](adr/0042-provider-profiles.md)). From 0.10, it can also run them on Claude straight from Anthropic with [`@boldare/askdare-anthropic`](../packages/askdare-anthropic/README.md), on an [adapter of your own](#an-adapter-of-your-own-experimental), and with a [provider and a key per bot](#a-provider-and-a-key-per-bot) ([ADR-0047](adr/0047-native-adapters-and-state.md)).

On OpenRouter, use a model [on the list](#verified-models): we tested Claude Haiku 5.5, Claude Sonnet 5.6 and GLM 5.3. Others may work, but some fail in ways a visitor sees.

[Claude straight from Anthropic](#claude-from-anthropic) isn't on that list. Its live smoke test has passed on Claude Sonnet 5.6 only, and parts of it, such as an answer that another model takes over after a refusal, haven't run live in askdare yet.

## What each provider keeps

Where a bot's conversations live, and what its provider keeps of each request, depend on the route:

| Route | Where conversations live | What the provider keeps of a request | An EU option |
| --- | --- | --- | --- |
| OpenAI with the default store | At OpenAI, in your project, with no expiry. Deleting a conversation doesn't erase its messages: someone with your project's key and a message's ID can still read it ([What deleting does at OpenAI](privacy.md#what-deleting-does-at-openai)) | Stored responses for 30 days by default, and abuse-monitoring logs for up to 30 days ([Responses](privacy.md#responses)) | Not for conversations: OpenAI's residency page doesn't list `/v1/conversations` ([Keeping chat data in the EU](recipe-eu.md)) |
| OpenAI with your own store | In your own store | No conversation and no response (`store: false`), and abuse-monitoring logs for up to 30 days. Attached files go to OpenAI Files unless `files` is set ([With your own conversation store](privacy.md#with-your-own-conversation-store)) | OpenAI's EU endpoint with an EU project ([Keeping chat data in the EU](recipe-eu.md)) |
| OpenRouter | In your own store. OpenRouter stores no conversation unless logging is turned on in your account | Generated output for up to 48 hours unless you turn that off. By default, only upstream providers with zero data retention, except what their safety checks flag ([Where messages go](#where-messages-go)) | An EU address, on OpenRouter's Business or Enterprise plan ([Options](#options), [Keeping chat data in the EU](recipe-eu.md)) |
| Anthropic | In your own store, since Anthropic's API keeps no conversation | Read on 2026-12-24 ([data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)): prompts and answers aren't kept by default. "Covered Models" (Fable, Mythos and Opus 5.6) need 30-day retention, unless the organisation qualifies for them with zero data retention (ZDR). Otherwise Anthropic refuses the request. Content that safety systems flag may be kept for up to 2 years, ZDR included | None. Inference runs `global` (the default) or `us`, and data at rest is in the US ([Anthropic directly](recipe-eu.md#anthropic-directly)) |
| An [adapter of your own](#an-adapter-of-your-own-experimental) | In your own store | What its provider's terms say | What its provider's terms say |

This is a developer's reading of the vendors' pages, not legal advice. See [Privacy](privacy.md) and [Compliance](compliance.md).

## Set it up

1. **Move conversations to your own store.** OpenRouter keeps none, so askdare needs one that does, such as Postgres: [Own your data](own-your-data.md). Documents need an index of your own too (`knowledge.index`).
2. **Create a key** in OpenRouter's settings, with a **credit limit**, and put it in `OPENROUTER_API_KEY`, in `.env.local` and at your host. Don't reuse the key elsewhere.
3. **Pass the provider** to `createChatHandler`, and give your bots a model by its OpenRouter ID:

```ts
import { createChatHandler, openRouter } from '@boldare/askdare/next';
import { postgresConversations } from '@boldare/askdare-postgres';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots, // defineBot({ model: 'vendor/model', … })
  conversations: postgresConversations(),
  provider: openRouter({
    models: { 'vendor/model': { replies: 'after', promptCache: true } },
  }),
});
```

4. **Run `npx @boldare/askdare doctor`.** It checks the key and its credit limit, that OpenRouter has each bot's model, and, with one request of 16 tokens, that an upstream provider meets your [routing](#where-messages-go).

`openaiApiKey` and `provider` can't be set together.

### A provider and a key per bot

`provider` also takes a function that picks a provider and a key for each bot ([ADR-0047](adr/0047-native-adapters-and-state.md)), and `openai()` gives OpenAI with a key of its own:

```ts
import { createChatHandler, type ModelProvider, openai, openRouter } from '@boldare/askdare/next';

const docs = openai(); // OPENAI_API_KEY
const customers = new Map<string, ModelProvider>(); // one handle per key

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  files: { store: s3Files({ bucket, region, credentials }) }, // for bots with attachments
  provider: async ({ botId }) => {
    if (botId === 'docs') return docs;
    const apiKey = await keyFor(botId); // your own lookup: it throws when there is none
    const known = customers.get(apiKey) ?? openRouter({ apiKey, models });
    customers.set(apiKey, known);
    return known;
  },
});
```

`anthropic({ apiKey })` from [`@boldare/askdare-anthropic`](#claude-from-anthropic) works in a provider function as `openRouter({ apiKey })` does, with one handle per key.

- **The bot's ID and nothing else.** The function gets `{ botId }` of a bot you registered, never the request, the visitor or the page, so a visitor can't steer it ([ADR-0004](adr/0004-threat-model.md)).
- **No silent default.** A bot without a provider is never moved to another account. It answers `bot_unavailable`, and the log names the bot, never what the function threw or returned, which could hold a key:

  | When the function | The log says |
  | --- | --- |
  | returns `undefined` | `The provider resolver returned no provider for bot "<id>".` |
  | throws or rejects | `The provider resolver failed for bot "<id>".` |
  | returns something that isn't a provider | `The provider resolver returned something other than a provider for bot "<id>".` |
  | takes longer than 10 seconds | `The provider resolver took longer than 10 s for bot "<id>".` |

- **Called for each operation that needs a model:** a message, an answer to an approval card, a recording, the input checks of a live message or a form's values, a message in the console's playground, an eval case, the fingerprints an eval run asks for first, and `doctor`. askdare doesn't keep the answer, so a rotated key works at once. Cache your own lookups, and return the same handle while the key is the same: each new handle gets a client of its own.
- **What it needs:** a `conversations` store that keeps items (`openaiConversations()` is refused, since it is tied to one key), and `files` for bots with attachments, since `sweep()` deletes files without knowing their bot and couldn't pick a key for OpenAI Files. `openaiApiKey` can't be set. `createChatHandler` throws at startup otherwise.
- **Checked per bot.** The refusals of [What works, and what doesn't](#what-works-and-what-doesnt) come when a bot first gets a provider, once per bot and handle, and answer `bot_unavailable` instead of stopping the app. `npx @boldare/askdare doctor` resolves every bot and checks each with its own provider and key, so a deploy can find them first.
- **The model stays the bot's.** Model IDs differ between providers, so a bot that moves changes `model` and `provider` together.
- **Changing a bot's key** loses its earlier reasoning and nothing else: a provider drops reasoning that another account wrote. A bot's `knowledge.vectorStoreId` must be in the project of its key. `openaiEmbedder()` keeps its own key. Files sent to OpenAI Files before the move expire there within 30 days.
- **Restrict each key** to what askdare needs, and give it a spend limit ([ADR-0004](adr/0004-threat-model.md)): one process now holds the keys of several accounts.
- **Keep keys out of bot definitions and out of code.** Look each one up in the function, as `keyFor` does above ([ADR-0047](adr/0047-native-adapters-and-state.md), Consequences).

`openai()` takes two options:

| Option | Default | Notes |
| --- | --- | --- |
| `apiKey` | `process.env.OPENAI_API_KEY` | Read on the first request. A given key is the only setting taken: no organization, project, base URL or custom headers come from the environment. Given but `undefined` or empty, the bot answers `bot_unavailable` and `OPENAI_API_KEY` is never read |
| `baseURL` | `https://api.openai.com/v1` | An https URL, or http on this machine. Without `apiKey`, `OPENAI_BASE_URL` applies when `baseURL` is unset |

With `openai()`, vector stores, web search and compaction run on its key, and so do moderation and voice unless [`services`](#voice-and-moderation-from-openai) names another. It never follows a redirect. Like a function, it needs a store that keeps items and `files` for attachments, and `openaiApiKey` can't be set.

### Options

| Option | Default | Notes |
| --- | --- | --- |
| `apiKey` | `process.env.OPENROUTER_API_KEY` | Read on the first request, so `next build` needs no key. Given but `undefined` or empty, the bot answers `bot_unavailable` and `OPENROUTER_API_KEY` is never read |
| `models` | `{}` | How each model behaves; see below |
| `routing` | `{ zdr: true, dataCollection: 'deny' }` | Which upstream providers may get your visitors' messages; see [Where messages go](#where-messages-go) |
| `baseURL` | `https://openrouter.ai/api/v1` | `https://eu.openrouter.ai/api/v1` sends requests only to providers in Europe, the UK and Switzerland included, and fails when none serves the model. It needs OpenRouter's Business or Enterprise plan. See [Keeping chat data in the EU](recipe-eu.md) |
| `attribution` | none | `{ url, title? }` names your app to OpenRouter. **It gives the app a public page on openrouter.ai**, so leave it out for anything you haven't announced |

`models` describes a model on OpenRouter, by its ID. A model without an entry runs with the defaults, and the server logs a warning: at startup, or with a provider function when a bot first gets a handle.

| Key | Default | Meaning |
| --- | --- | --- |
| `replies` | `'after'` | When a bot with `widget.replies: 'suggest'` may offer reply options: `'after'` the answer; `'before'` it, for a model that otherwise drops them (one more model call per answer with options); or `'off'` |
| `promptCache` | `false` | `true` asks for prompt caching, which Claude models do only on request |
| `structuredOutputs` | `false` | `true` lets the model grade [eval runs](eval.md) (`eval.grader`) |

### Voice and moderation from OpenAI

OpenRouter and Anthropic have no transcription and no moderation. To keep `voice` and `moderation` on bots that run there, name OpenAI for them in `services` ([ADR-0047](adr/0047-native-adapters-and-state.md), decision 6):

```ts
import { createChatHandler, openai, openRouter } from '@boldare/askdare/next';

const speech = openai({ apiKey: process.env.SPEECH_OPENAI_KEY });

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: openRouter({ models }),
  services: { transcription: speech, moderation: speech },
});
```

- **Never implied.** An `OPENAI_API_KEY` in the environment isn't enough: a site that chose another provider would otherwise send recordings or messages to OpenAI without deciding to. Without an entry, a bot with `voice` or `moderation` on OpenRouter, on Claude or on an adapter is refused, and the message names `services.transcription` or `services.moderation`.
- **For every bot that uses it.** `services.transcription` transcribes the dictations of every bot with `voice`, and `services.moderation` checks the texts of every bot with `moderation`, bots on OpenAI included. A bot's provider never decides where its recordings and moderated texts go once the entry is set.
- **`openai()` or a function.** An entry is `openai()`, with its own `apiKey` or with `OPENAI_API_KEY`. Other providers, such as `openRouter()` or `anthropic()`, are refused at startup. A function gets `{ botId }` and returns `openai()`, with the rules of a [provider function](#a-provider-and-a-key-per-bot): askdare doesn't keep its answer, and a failure answers `bot_unavailable`, with the log in the same words, `services.transcription` or `services.moderation` in place of `provider`. The transcription function runs for each dictation. The moderation function runs for each operation of a bot with `moderation` that needs a model, so a broken one stops that bot. One more failure is its own:

  | When the function | The log says |
  | --- | --- |
  | returns another provider | `The services.transcription resolver returned OpenRouter for bot "<id>", which has no transcription.` |

- **What `doctor` shows.** For each bot that uses a service, a line that says where its recordings or messages go, such as `This bot's recordings go to OpenAI for transcription (services.transcription).`, then that service's checks with its own key: the transcription model and one second of silence, or one free moderation request.
- **Costs.** Transcription is billed to the key of `services.transcription`. Moderation is free.
- **When the moderation request fails**, the message passes with one log line, as for a bot on OpenAI ([Guardrails](guardrails.md)). When an entry can't give a key, such as `openai({ apiKey: '' })`, what needs it answers `bot_unavailable` before anything is sent: each dictation, or each operation of a bot with `moderation`.
- **Web search isn't a service.** OpenAI runs it inside its own model's call, so a bot on OpenRouter or on Claude can't borrow it. Write a tool instead.
- **Embeddings don't change.** `openaiEmbedder()` keeps its own key, and each search of your documents still goes to the provider that embeds it.

### A fallback model

`fallback` names another model for a bot, which answers the rest of a turn when the bot's own model fails for a while ([ADR-0047](adr/0047-native-adapters-and-state.md), decision 10). It is off unless set:

```ts
import { createChatHandler, openai, openRouter } from '@boldare/askdare/next';

const backup = openai({ apiKey: process.env.BACKUP_OPENAI_API_KEY });

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: openRouter({ models }),
  fallback: ({ botId }) =>
    botId === 'support' ? { provider: backup, model: '<backup model>' } : undefined,
});
```

- **When.** The turn's first model call failed, after the usual retries, and the bot's provider calls the failure temporary, such as a rate limit, a server error, an overload, a timeout or a lost connection. Nothing had reached the visitor yet, and no tool had run.
  - On OpenAI that is a lost connection, the SDK's own timeout, a 408, 429 or 5xx without a billing code, and a server error or rate limit inside the stream.
  - On OpenRouter, what askdare's [classifier](#when-something-fails) calls temporary, except a refusal or a content policy.
  - On an [adapter](#an-adapter-of-your-own-experimental), what its `classify` calls `temporary`.
- **Never** in these cases. The turn ends with the bot's own error, or its refusal:
  - a refusal, or a message the provider blocked
  - a spend limit, an account without credits, or another setup error
  - a conversation that is too long
  - a call that failed after anything reached the visitor, such as the first words or that the model is thinking, even what output checks hold back
  - a failure on a later step, after a tool ran
  - a turn that answers an approval card, which runs or declines a tool first
  - a conversation that compaction summarized: the summary is for the bot's own model family
  - a turn whose deadline passed, or whose visitor left before it started
  - an [eval](eval.md) case
- **For how long.** The rest of that turn, its tool rounds included. The next turn tries the bot's own model first. A turn moves once: when the fallback fails too, the turn ends with the fallback's error. The fallback has what is left of the bot's `limits.turnTimeoutMs`.
- **What it takes.** The function gets `{ botId }` and nothing else, and returns `{ provider, model }`, or `undefined` for a bot without a fallback. `provider` is anything that [`provider`](#a-provider-and-a-key-per-bot) takes. `model` is what `defineBot` takes, an ID or `{ id, reasoning, verbosity }`. The bot's own model settings don't carry over. The function runs for every turn that needs it, and askdare keeps nothing of its answer, as with a provider function.
- **What it needs.** A `conversations` store that keeps items, since a conversation kept at OpenAI can't continue on another model. And `files` for bots with attachments, since files kept at OpenAI Files belong to one key. `createChatHandler` throws at startup otherwise.
- **Checks.** The bot is checked on the fallback's provider with the fallback's model and settings, as on a provider a function returns: when it first gets that fallback, once per handle, bot and model. Voice, moderation and eval stay with the bot's own provider or `services`, so those checks leave them out. `npx @boldare/askdare doctor` adds a line such as `When <bot model> fails for a while, this bot's conversation goes to <model> on OpenRouter (fallback).`, then the fallback's own checks with its model. A bot whose function returns `undefined` gets no such lines.
- **When the fallback can't be had,** the turn ends with the bot's own error. The log says why, and never what the function threw or returned:

  | When | The log says |
  | --- | --- |
  | the function throws or rejects | `The fallback resolver failed for bot "<id>".` |
  | it takes longer than 10 seconds | `The fallback resolver took longer than 10 s for bot "<id>".` |
  | it returns something other than `{ provider, model }` | `The fallback resolver returned something other than { provider, model } for bot "<id>".` |
  | it returns a model that `defineBot` would refuse | `The fallback resolver returned an invalid model for bot "<id>".` |
  | the bot fails its checks on the fallback's provider | `The fallback model of bot "<id>" can't run on <provider>. …` |
  | the fallback's key is empty | `Bot "<id>": the apiKey given to openai() in fallback is empty.` |
  | the fallback reads a key that isn't set | `Bot "<id>": fallback is openai() without an apiKey, and OPENAI_API_KEY is not set.` |

  `onError` gets each as `bot_unavailable`, besides the bot's own failure.
- **Reports.** [`onUsage`](route-handler.md#onusage) gets the model that answered as `model`, and `fallbackFrom: { model, provider }` names the bot's own, with `openai` or the profile's or adapter's ID. `onError` still gets the bot's own failure, so your monitoring sees the outage. The [dashboard](admin.md#4-add-the-dashboard) counts the turns that moved. The fallback's answer is stored like any other, and later turns read it.
- **Costs.** The fallback's call reserves one more model call of the bot's budgets before it starts, for what the fallback's model can write. When that is more than the bot's own model writes, the call already held for the next step is raised by the difference. When a budget can't hold it, the turn ends with the bot's own error. The fallback's provider bills its calls, and its prompt cache starts empty. The bot's failed call may have been billed too, so `onUsage` has no `costUsd` for the turn, and on a provider that reports charges the dashboard shows the known part as "at least".
- **Privacy.** The conversation goes to the fallback's provider: a second company, when it isn't the bot's own. Name it in your privacy notice ([Privacy](privacy.md#with-a-fallback-model)). The earlier reasoning stays behind, since only the provider that wrote it can read it, and native content goes only to its own provider.
- **Eval never falls back.** An eval case runs on the bot's own model, so its verdicts and fingerprint are that model's. The console's playground falls back like the chat.

## What works, and what doesn't

Answers, your tools, MCP tools, your own knowledge index, reply options, handoff, forms, live chat, output checks, prompt versions, budgets and eval run through the same code as on OpenAI. What only OpenAI has isn't there, and `createChatHandler` refuses to start with it, naming the bot and what to do. Voice and moderation are back once [`services`](#voice-and-moderation-from-openai) names OpenAI for them. With a [provider function](#a-provider-and-a-key-per-bot), the bot answers `bot_unavailable` with the same words when it first gets OpenRouter:

| Refused | Use instead |
| --- | --- |
| No `conversations`, or `openaiConversations()` | A store of your own, such as `postgresConversations()` |
| `knowledge.vectorStoreId` | `knowledge.index` |
| `webSearch` | — |
| `moderation` | `services.moderation`, or your own check in `onInput` and `onOutput` |
| `voice` | `services.transcription` |
| `limits.compactAt` | `limits.maxTurns` |
| `eval.serviceTier: 'flex'` | — |
| `eval.grader` on a model without `structuredOutputs: true` | A model that has it |
| A model ID ending in `:online`, a preset (`@preset/…`) or a router (`openrouter/…`), for a bot or `eval.grader` | The model's own ID; see below |
| `attachments` | Off: Claude reads images and PDFs here, but not every listed model does |
| `model.verbosity` | Ask for shorter answers in the instructions: on Claude the setting changed nothing. `model.reasoning.effort` works |

**Which model IDs work.** Use the ID of one model. It may end in `:nitro`, `:floor` or `:exacto`, which only change which of the allowed upstream providers comes first (`:nitro` can pick a dearer priority tier, `:floor` a slower cheap one), or in `:free`, a model of its own with lower rate limits. All of them stay within your [routing](#where-messages-go). An entry in `models` is for the exact ID, suffix included. askdare refuses the rest: `:online` sends what visitors write to a web search company, a preset can bring its own instructions, tools and routing, a router picks another model each time, and an unknown suffix could do any of that. Routers of other companies have ordinary-looking IDs, so askdare can't refuse them at startup; `doctor` warns when a model has no price of its own, which is how they are listed. A `~vendor/family-latest` alias works, but the model behind it changes without notice, so what you tested may not be what answers.

**Switching an existing site.** Conversations in your own store go on: the new model gets their text, tool calls and results. The old model's hidden reasoning stays behind, since only the provider that wrote it can read it. A file an earlier message sent to OpenAI Files is replaced with a note; it expires at OpenAI within 30 days, and deleting the conversation no longer deletes it there.

## Where messages go

Every message, answer, tool result and passage from your documents passes through OpenRouter in clear text, and on to the company that runs the model (the *upstream provider*), which OpenRouter picks for each request. By default askdare asks for upstream providers that keep nothing:

- `zdr: true` allows only endpoints with zero data retention.
- `dataCollection: 'deny'` leaves out providers that may store prompts or train on them.

With `zdr: false` or `dataCollection: 'allow'`, more upstream providers can answer, often cheaper, and some of them may keep your visitors' messages or train on them. Change your privacy notice first.

What the strict setting does **not** cover:

- **Safety retention.** Some zero-retention endpoints still keep content that their safety checks flag. Only the "ZDR only" setting of your OpenRouter account excludes them; askdare can't ask for it.
- **Screening.** OpenRouter screens all traffic for child sexual abuse material, and may keep what it flags.
- **No guarantee.** OpenRouter's [data processing agreement](https://openrouter.ai/assets/data-processing-agreement.pdf) says that this routing doesn't guarantee what an upstream provider does.
- **Your account's settings.** OpenRouter doesn't store conversations unless logging is turned on in the account, but it may keep generated output for up to 48 hours unless you turn that off. Check both.

OpenRouter also gets the `safety_identifier` that OpenAI would ([Privacy](privacy.md#safety_identifier)), and nothing of your OpenAI setup: no key, organization, project or custom headers.

**OpenAI may still be involved.** [`services`](#voice-and-moderation-from-openai) sends the recordings of bots with `voice` and the texts of bots with `moderation` to OpenAI, with the key you give it, or with `OPENAI_API_KEY` for `openai()` without `apiKey`. `openaiEmbedder()` sends each search of your documents, and the documents themselves at `kb sync`, to OpenAI with `OPENAI_API_KEY`. To use no OpenAI at all, leave out `services`, and write your own `Embedder` (the interface is exported from `@boldare/askdare`) and pass it to your index.

For your privacy notice: name OpenRouter, Inc. (USA) as a processor, with the providers it passes messages to. Its [sub-processors](https://trust.openrouter.ai) are public. More in [Compliance](compliance.md#roles-and-the-dpa).

## Costs

OpenRouter says what it charged for each call, so [`onUsage`](route-handler.md#onusage) gets `costUsd`: the turn's cost in US dollars. It is there only when every call of the turn reported one, so it is never a partial sum. A turn that failed or was stopped has none, and neither has one whose call was tried again after a lost connection or a timeout, or one that moved to a [fallback model](#a-fallback-model): OpenRouter may have billed the attempt that got no answer too. On your own upstream key (OpenRouter's BYOK) it is absent, because OpenRouter doesn't see that bill.

The [dashboard](admin.md#4-add-the-dashboard) uses these costs before your `prices`, and also keeps the known part of a turn that broke off: a sum that may miss a billed call shows as "at least". That matters for open-weight models, whose price depends on who answered.

The key's credit limit is your backstop, as the project's hard limit is on OpenAI. Budgets such as `dailyTokens` count tokens on both. When a model call reports no usage, or counts that can't be true, the turn keeps the estimate it reserved instead of getting it back, and its tokens show as zero in `onUsage`.

## When something fails

In development the chat shows the reason; otherwise look in the server log or `onError`. OpenRouter's own message is never logged, since it can quote the conversation.

| Explanation | What to do |
| --- | --- |
| `OPENROUTER_API_KEY is not set. …` | Set it where the app runs |
| `OpenRouter rejected the API key. …` | Check the key: it may be disabled or expired |
| `OpenRouter refused the payment: …` | Add credits, or raise the key's limit or the budget |
| `OpenRouter refused the request (403): …` | Check the key's limits and your account's guardrails |
| `OpenRouter's address answered with a redirect …` | Check `baseURL`: askdare never follows a redirect, which would send the conversation elsewhere |
| `OpenRouter doesn't have the bot's model. …` | Check the ID at [openrouter.ai/models](https://openrouter.ai/models) |
| `No upstream provider of the bot's model meets openRouter's routing. …` | Pick another model, or relax `routing` |
| `OpenRouter refused the request field …` | Update `@boldare/askdare`, or [report it](https://github.com/boldare/askdare/issues/new/choose) |
| `OpenRouter refused the conversation as askdare sent it (invalid_prompt) …` | The same: sending the message again gives the same answer. The visitor can start a new conversation |

A rate limit or an outage shows visitors "The assistant is temporarily unavailable. Please try again." With [`fallback`](#a-fallback-model), another model answers such a turn instead, when nothing had reached the visitor yet. See [status.openrouter.ai](https://status.openrouter.ai). A 503 that keeps coming back can also mean that no upstream provider meets your `routing`; the log says so.

**A guardrail of your OpenRouter account that blocks content** (its prompt injection check or a content filter set to *block*) shows visitors "This message cannot be processed." The log says that a guardrail blocked it, never what it found. The blocked message stays in the history, but askdare leaves it, with its page description and files, out of every later request: OpenRouter checks the whole conversation again each time, and it would block the rest. The conversation goes on with the visitor's next message. A block after a tool call is different, since it can be about what the tool returned: then nothing is left out, and if the next messages are blocked too, the visitor needs a new conversation. If your tools or knowledge return text that trips the check, set the guardrail to *redact* or *flag*.

## Claude from Anthropic

[`@boldare/askdare-anthropic`](../packages/askdare-anthropic/README.md) runs bots on Claude straight from Anthropic's Messages API, under your own contract with Anthropic ([ADR-0047](adr/0047-native-adapters-and-state.md)). It is an [adapter](#an-adapter-of-your-own-experimental) on askdare's model port, which is experimental until 1.0: a minor release may change it.

What has run, and what hasn't:

- The package's tests run against a fake of Anthropic's API, built from streams recorded in spike S15.
- Its live smoke test passed on Claude Sonnet 5.6 on 28 and 29 December 2026. The release checklist runs it again on Sonnet or Opus before a release that changes the add-on.
- It isn't on the [verified list](#verified-models).
- Not confirmed yet: a real refusal, Anthropic's wording for a prompt that is too long, and output at high effort. No prompt of the live test is meant to be refused, so an answer that another model takes over with `refusalFallback` hasn't run live.

### Use it

1. **Install the package:** `npm install @boldare/askdare-anthropic`.
2. **Keep conversations in your own store,** since Anthropic's API keeps none and askdare sends each one whole. For Postgres: `npm install @boldare/askdare-postgres`, set `DATABASE_URL`, and run `npx askdare-postgres migrate` ([Own your data](own-your-data.md)). To try it on your machine first, pass `conversations: memoryConversations()` from `@boldare/askdare` instead: it forgets everything on a restart.
3. **Create a key** in the Claude Console, in a workspace of its own with a spend limit, and put it in `ANTHROPIC_API_KEY`, in `.env.local` and at your host.
4. **Pass `provider: anthropic()`,** and give each bot its Claude model and `model.reasoning.effort`. The package names no model, and Anthropic's docs advise setting the effort, since the default is `medium` on some models and `high` on others.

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

```ts
defineBot({
  id: 'support',
  model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } },
  instructions: 'You answer questions about our product.',
});
```

5. **Run `npx @boldare/askdare doctor`.** It checks the key and each bot's model through Anthropic's free models endpoint. Then it makes one free token count with a `system` message in it, which finds an account without credits and a model that refuses such messages. It also reads each bot's instructions twice, at least a second apart, and warns when they differ.

Without `OPENAI_API_KEY`, `doctor` warns that it can't tell which key the app needs. That is fine for an app whose bots all run on Claude and that uses nothing of OpenAI's.

For some bots only, or with a key per bot, return `anthropic({ apiKey })` from a [provider function](#a-provider-and-a-key-per-bot).

### Its options

| Option | Default | Notes |
| --- | --- | --- |
| `apiKey` | `process.env.ANTHROPIC_API_KEY` | Read on the first request. A key given here is the only one used. Given but `undefined` or empty, the bot answers `bot_unavailable`, and `ANTHROPIC_API_KEY` is never read |
| `baseURL` | `https://api.anthropic.com` | An https URL, or http on this machine, with no user, password or query. `ANTHROPIC_BASE_URL` is never read |
| `models` | none | Settings by model ID, for the models that need any. See below |

| Key in `models` | Default | Meaning |
| --- | --- | --- |
| `replies` | `'before'` | When a bot with `widget.replies: 'suggest'` may offer reply options: `'before'` its answer, or `'off'`. `'after'` is refused: asked for options after the answer, Sonnet and Opus lost 7 of 10 answers in spike S15 |
| `structuredOutputs` | `false` | `true` lets the model grade [eval runs](eval.md) (`eval.grader`). Mark only models whose structured outputs you checked |
| `refusalFallback` | `false` | `true` lets Anthropic retry a refusal of this model on the model it recommends. It is a beta of Anthropic's API. See below |

A bad option, an unknown one included, throws a `TypeError` when `anthropic()` is called, without printing the key.

### What a bot on Claude can't use

`createChatHandler` refuses these at startup. With a provider function, the bot answers `bot_unavailable` from its first message instead, except without a conversation store or with attachments but no `files`: a provider function needs those at startup anyway.

- no conversation store of your own
- `knowledge.vectorStoreId` and `webSearch`
- `moderation` and `voice`, unless [`services`](#voice-and-moderation-from-openai) names a provider for them
- `attachments` without `files`
- `limits.compactAt`. Bound conversations with `limits.maxTurns`.
- `eval.serviceTier`
- `eval.grader` on a model without `structuredOutputs: true`
- `model.verbosity`, and an effort Claude doesn't take. `model.reasoning.effort` takes `low`, `medium`, `high`, `xhigh` and `max`.

### What is different on Claude

- **Reply options come before the answer.** On Sonnet and Opus that is one more call on the turns that offer them, about 1 s in spike S15, which measured it with a throwaway adapter.
- **Prompt caching is on,** with Anthropic's 5-minute lifetime.
- **Instructions are read once per turn.** Instructions that change between turns, such as a date or a stock level, cost Claude's earlier reasoning and part of the cache. Put facts that change in a [tool](tools.md) ([ADR-0047](adr/0047-native-adapters-and-state.md), decision 3). Outside production, the adapter warns once per handle and model.
- **A declined turn is left out of later requests,** since Claude keeps refusing a conversation while it holds one. History still shows it.
- **`refusalFallback`** lets Anthropic hand a declined turn to another Claude model, possibly an older or smaller one. It is a beta of Anthropic's API, off by default, and an answer that another model takes over hasn't run live. Haiku 5.5 has no fallback, and `doctor` finds that. See [Another try after a refusal](../packages/askdare-anthropic/README.md#another-try-after-a-refusal).
- **Your store keeps Claude's own content** beside each answer, thinking included, and deletes it with the conversation. In spike S15, with a throwaway adapter, a 20-turn conversation took 79 to 106 KB, 58 to 75 KB of it Claude's content.
- **Attachments, knowledge and the grader** have their own rules: see the README's [Attachments](../packages/askdare-anthropic/README.md#attachments), [Knowledge](../packages/askdare-anthropic/README.md#knowledge) and [Grading eval runs](../packages/askdare-anthropic/README.md#grading-eval-runs).

### Its key

- **`ANTHROPIC_API_KEY` is read only without `apiKey`,** on the first request, so `next build` needs no key.
- **None of the SDK's other environment variables apply:** not its base URL, custom headers, log level or tracing, and no other credential.
- **Only known headers go out:** the SDK's own, the API version and the key, and for a model with `refusalFallback` one beta header.
- **The address must be https,** or http on this machine. A request to another address never leaves, and redirects aren't followed.
- **The key lives in the handle's closure.** Printing the handle shows none, and nothing askdare logs or reports does.

### What Anthropic keeps

- **Prompts and answers,** as Anthropic's [data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) page read on 2026-12-24: not kept by default. "Covered Models" (Fable, Mythos and Opus 5.6) need 30-day retention, unless the organisation qualifies for them with zero data retention (ZDR). Otherwise Anthropic refuses the request: the bot answers `bot_unavailable`, and the log names data retention among what to check.
- **Flagged content.** What Anthropic's safety systems flag may be kept for up to 2 years, ZDR included.
- **No EU region.** Inference runs `global` or `us`, and data at rest is in the US. askdare sends no region, so Anthropic's default, `global`, applies. See [Anthropic directly](recipe-eu.md#anthropic-directly).
- **Files go inline** from your file store, never to Anthropic's Files API.
- **The end user's pseudonym** goes as `metadata.user_id`: the same HMAC OpenAI gets as `safety_identifier`, never an ID or an e-mail.
- **With `refusalFallback`,** the model that answers works under its own data retention.
- **OpenAI may still be involved.** With `services` and `openaiEmbedder()`, OpenAI gets the dictations, moderated texts and searches of your documents that those send.

More in [With Anthropic](privacy.md#with-anthropic).

### What Claude costs

- **No `costUsd`.** Anthropic returns tokens, not a charge.
- **Set `prices`** for the [dashboard](admin.md#4-add-the-dashboard), for each model, with `cachedInput` and `cacheWrite` ([the admin README](../packages/askdare-admin/README.md)). Without `cacheWrite`, cache writes are priced as plain input, 20 % below what Claude charges for them.
- **Haiku 5.5 costs five times more for prompts above 100,000 tokens,** which daily totals can't show ([ADR-0047](adr/0047-native-adapters-and-state.md), decision 8).
- **With `refusalFallback`,** every attempt is billed at its own model's price, and `usageByModel` gives each model's part. Set `prices` for the models Anthropic may fall back to as well.
- **What a chat costs.** In spike S15, with a throwaway adapter and at list prices, a 20-turn conversation cost 0.0035 USD on Haiku 5.5, 0.056 on Sonnet 5.6 and 0.19 on Opus 5.6.

Budgets and limits are in [Costs](costs.md).

### When Claude fails

- A bad key, an unknown model, an account without credits, a spend limit or a retention the model needs: `bot_unavailable`, and the log says what to check.
- A rate limit, an overload or a server error: "The assistant is temporarily unavailable. Please try again." With [`fallback`](#a-fallback-model), another model answers such a turn instead, when nothing had reached the visitor yet.
- A conversation too long for the model: "This conversation is too long. Please start a new one."
- Claude declines: the usual text for a refusal, and later requests leave that turn out.

Errors are logged with their kind, status, code and request ID, never with Anthropic's message, which can quote the request. Every case is in the README's [Errors](../packages/askdare-anthropic/README.md#errors) table.

## Verified models

"It speaks the Responses API" isn't enough: in our tests, one model leaked internal markers into its answers, and another endpoint hid every error behind HTTP 200. So we list single models on single providers, each with the date we tested it.

| Provider | Model | Tested on | Settings to copy |
| --- | --- | --- | --- |
| OpenRouter | `anthropic/claude-haiku-5.5` | 24 December 2026 | `{ replies: 'after', promptCache: true, structuredOutputs: true }` |
| OpenRouter | `anthropic/claude-sonnet-5.6` | 24 December 2026 | `{ replies: 'after', promptCache: true, structuredOutputs: true }` |
| OpenRouter | `z-ai/glm-5.3` | 24 December 2026 | `{ replies: 'after' }`, and on the bot `model: { id: 'z-ai/glm-5.3', reasoning: { effort: 'low' } }` |

What we measured, over a conversation of 20 turns with tools and documents, on the default [routing](#where-messages-go):

| Model | Cost per turn | First text (median) | Input read from the cache |
| --- | --- | --- | --- |
| Claude Haiku 5.5 | 0.0003 USD | 0.9 s | 94 % |
| Claude Sonnet 5.6 | 0.0059 USD | 2.2 s | 91 % |
| GLM 5.3, effort `low` | 0.0007 USD | 0.5 s | 93 % |

- It is one run per model, so expect other numbers on your bot.
- **Don't leave out GLM's effort.** At its own default it often spends the whole `limits.maxOutputTokens` on reasoning and answers nothing: 6 of 8 requests with a limit of 1,500 tokens. With `low`, all of them finished within 1,024.
- **GLM 5.3 takes text only,** and we don't list it for grading evals.
- The full numbers are in [ADR-0042](adr/0042-provider-profiles.md#9-the-verified-list-and-the-criteria-for-it).

## An adapter of your own (experimental)

A package can run bots on a model provider that askdare doesn't ship ([ADR-0047](adr/0047-native-adapters-and-state.md)). It implements `ModelAdapter`, one model call, and passes it to `modelProvider()` from `@boldare/askdare`. The handle goes to `provider`, for all bots or from a provider function. The port is experimental until 1.0: a minor release may change it, with a changeset.

```ts
import { type ModelAdapter, modelProvider } from '@boldare/askdare';
import { createChatHandler } from '@boldare/askdare/next';

const acme: ModelAdapter = {
  id: 'acme', // marks its native items and reports
  version: '1.0.0', // change it when what the adapter sends changes
  label: 'Acme',
  capabilities: {
    appendOnly: false,
    inlineFiles: false,
    modelSettings: ['model.reasoning.effort'],
    defaultMaxOutputTokens: 4_096, // sent when call.maxOutputTokens is undefined
    model: () => ({ replies: 'after' }),
  },
  async *respond(call) {
    // Send call.instructions, call.items and call.tools to Acme with call.signal, then:
    yield { type: 'text', delta: 'Hello!' };
    yield {
      type: 'done',
      stop: 'end',
      items: [{ id: 'msg_1', type: 'message', role: 'assistant', parts: [{ type: 'text', text: 'Hello!' }] }],
      usage: { inputTokens: 12, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 2, reasoningTokens: 0 },
      model: call.model,
    };
  },
  classify: () => ({ kind: 'temporary' }),
  diagnose: async ({ model }) => [{ status: 'ok', title: `Acme has ${model}.` }],
};

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  conversations: postgresConversations(),
  provider: modelProvider(acme),
});
```

- **What `modelProvider()` takes.** An object with `respond`, `classify` and `diagnose`, an `id` of lowercase letters, digits and hyphens (`openai` and `openrouter` are askdare's own), a one-line `version` and `label`, and `capabilities` with a whole `defaultMaxOutputTokens` from 16 to 128,000. It throws a `TypeError` otherwise, without printing the adapter. It copies `id`, `version`, `label` and the capabilities' values once, `defaultMaxOutputTokens` included, so a later change to them on the adapter changes nothing. Only `capabilities.model()` is called again, on every turn and grader call. The adapter keeps its own key.
- **What askdare keeps.** Budgets, tool argument checks, approvals, handoff, forms, reply options, guardrails, citations, the order of stored items and the protocol stay in core, as on OpenAI. The adapter turns one `ModelCall` into its provider's request, and the answer into `text`, `reasoning` and `call` events and one `done` with the items to store.
- **What a call holds.** The bot's model, settings, instructions and output limit, the conversation as stored items with this adapter's own native items, every tool of the bot as JSON Schema on every call, `toolChoice: 'none'` on the last step with a `note` to send after the tool results, and `endUser`, the same pseudonym OpenAI gets. A native item's `covers` names the items its `data` stands for. `maxOutputTokens` is the bot's `limits.maxOutputTokens`, or `undefined` when the bot sets none and the call isn't a turn's last step: the adapter then sends `capabilities.defaultMaxOutputTokens`. `files` holds the bytes of the conversation's file parts by `fileId`, read from your file store, for an adapter with `inlineFiles`. The eval grader's call has the grader's model, settings and prompt, one user message, no tools, and `outputSchema`, the JSON Schema its answer must follow. When the provider says the answer broke the schema, the adapter ends with a `done` without a message, and the case is reported as not graded.
- **The capabilities.** `appendOnly: true` for a provider that checks that a conversation is append-only, as Claude does: askdare then reads the instructions once per turn, places its notes after the visitor's messages, and leaves out a declined turn. `doctor` warns when a bot's instructions change between two reads at least a second apart. `inlineFiles` says whether the adapter reads images and PDFs from your file store. `modelSettings` lists the settings it sends, and `reasoningEfforts` the values of `model.reasoning.effort` it takes, every value when left out. `defaultMaxOutputTokens` is the output limit it sends, reasoning included, when a call's `maxOutputTokens` is `undefined`, and budgets reserve it for each such call. `model(id)` says when a model may suggest replies, and with `structuredOutputs: true` that it follows `outputSchema`, so it may be `eval.grader`.
- **What is checked.** Only the text that was streamed is stored. Function calls run only when `done` stops with `tool_calls`. Native items are kept only for the adapter's own `id`, and only when their `covers` name items of the same `done`. They are stored after its messages and calls, whatever their place in `items`, and their `data` must be a JSON value of at most 1,000,000 characters. A call ID that the conversation already has is an `upstream_error`, so an adapter of a provider without call IDs makes its own, unique ones. Usage without tokens counts as unknown, never as free. An `end` without text is an `upstream_error` in a turn, and an answer that is not graded for the eval grader. Failures go through `classify`, and only its kind, status, code, request ID and advice are logged, never the error's message. `doctor` keeps at most 8 of the adapter's checks, and waits 20 seconds for them.
- **Refused at startup**, with the same words as on OpenRouter: no conversation store of your own, `knowledge.vectorStoreId`, `webSearch`, `moderation` and `voice` unless [`services`](#voice-and-moderation-from-openai) names OpenAI for them, `limits.compactAt`, `eval.serviceTier`, attachments without `files` or on an adapter that reads no files, a model setting the adapter doesn't list, an effort outside its `reasoningEfforts`, a model its `capabilities.model()` throws for or gives no valid `replies`, and `eval.grader` on a model that `capabilities.model()` doesn't mark `structuredOutputs: true`. The bot's and the grader's model and settings are checked alike. With a provider function, the bot answers `bot_unavailable` instead when it first gets the adapter. The store and `files` are the exception: a provider function needs them at startup anyway.

**Test it with the contract suite.** `modelAdapterContract` from `@boldare/askdare/testing` runs an adapter through text, a call without an output limit, parallel calls, replay, every stop reason, a stream that breaks off, an abort and usage. Give it a fake of your provider's API that plays the scenario it asks for: `text`, `parallel_calls`, `replay`, `max_output_tokens`, `refusal` or `broken_stream`.

```ts
import { modelAdapterContract } from '@boldare/askdare/testing';
import { describe, expect, it } from 'vitest';

modelAdapterContract('acme', (scenario) => acmeAdapter({ fetch: fakeAcmeApi(scenario) }), {
  describe,
  it,
  expect,
  model: 'acme-model',
});
```

## What a provider must pass

The rules are public and the same for every provider, whoever asks.

1. **Our own test run.** We run the probes in [`spikes/s6b-open-responses`](https://github.com/boldare/askdare/tree/main/spikes/s6b-open-responses) ourselves, against each model to be listed, and publish the numbers with their date. A provider's own results are welcome and tell us where to look, but they don't replace the run. A model passes when:
   - its stream has the events and usage the library reads, and every turn of a 20-turn conversation finishes
   - it calls several tools in one step, with valid arguments
   - it answers in text when no tool may be called, and never writes a tool call into the answer
   - it accepts its own earlier reasoning and tool calls back
   - `suggest_replies` works after the answer, before it, or is listed as off
2. **A public data processing agreement and list of sub-processors.** You need both to put a chatbot in front of people in the EU, and you should be able to read them before you sign up.
3. **An option that keeps no conversation content.** You can keep conversations in [your own store](own-your-data.md), so the provider must be able to answer without storing them. Short-lived abuse monitoring is acceptable when it is documented.
4. **Errors that can be told apart.** A bad key, no credits, an unknown model, a rate limit and a conversation that is too long must each be recognisable, so the visitor sees the right message and `doctor` names the cause.
5. **A live run before each release.** The listed models are tested again before a release that touches the provider path. A model that stops passing leaves the list.

Being listed says that these checks passed on that date. It isn't a promise about the provider's service, or a judgement of its contracts: check those against your own requirements ([Compliance](compliance.md#roles-and-the-dpa)).

## Suggest a provider

Open a [feature request](https://github.com/boldare/askdare/issues/new/choose) with the base URL, the models, links to the documents in points 2 and 3, and your own results of the probes if you ran them.
