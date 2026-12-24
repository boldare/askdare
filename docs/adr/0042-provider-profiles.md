# ADR-0042: Provider profiles in the public API: `openRouter()`, and what a provider must pass to be listed

- **Status:** Accepted, for 0.10 (moved from 0.9 on 2026-12-24). The probes ran that day on OpenRouter; helping.io's wait for a key, and it isn't listed whatever they show (decision 9).
- **Date:** 2026-12-22
- **Extends:** [ADR-0026](0026-provider-path.md), decisions 2, 3, 6 and 7. That ADR settled the mechanism (a profile of `src/openai/`, stateless, for verified models only); this one settles what an app writes. The accepted text stays as it is.
- **Extended by:** [ADR-0047](0047-native-adapters-and-state.md): `provider` also takes a function that picks a provider and key per bot (decision 1 here).
- **Related:** [ADR-0002](0002-openai-only-no-leaked-types.md) (no foreign types), [ADR-0004](0004-threat-model.md) (the client chooses nothing), [ADR-0006](0006-support-matrix-and-versioning.md) (public surface), [ADR-0015](0015-reply-options.md), [ADR-0019](0019-compliance-and-guardrails.md), [ADR-0024](0024-conversation-store.md), [ADR-0025](0025-knowledge-index.md), [ADR-0029](0029-compaction-for-item-stores.md), [ADR-0032](0032-admin-store.md), [ADR-0035](0035-eval.md), [ADR-0036](0036-model-settings.md), [ADR-0037](0037-file-store.md), [ADR-0038](0038-tools.md).
- **Evidence:** spike S6b ([findings](../../spikes/s6b-open-responses/FINDINGS.md), November 2026), helping.io's own report in [issue #323](https://github.com/boldare/askdare/issues/323) (2026-12-09, not reproduced by us), and the vendors' public pages, read on 2026-12-22 (see [Sources](#sources)).

## Context

ADR-0026 says a second provider is a profile of the existing gateway, but not what an app types, where, or what happens when a bot uses a feature the provider lacks. 0.9-o1 needs those answers. Two things changed since:

- **helping.io asked to be listed.** Its founder ran S6b's probes against `https://api.helping.io/stateless/v1` and published the results. So the profile must fit any endpoint that speaks Open Responses, and the list needs criteria that are public and the same for everyone.
- **0.10 chooses a provider and a key per bot**, through a resolver registered in code. What 0.9 ships must grow into that without a breaking change.

### What the providers' docs say today (2026-12-22)

| | OpenAI | OpenRouter | helping.io `/stateless/v1` |
| --- | --- | --- | --- |
| `store: false` | Nothing kept as application state; abuse logs up to 30 days unless the organisation has ZDR | The only mode: `store: true` and `previous_response_id` answer 400 | **Accepted, but the response is stored anyway** |
| Encrypted reasoning without `include` | Returned by default in stateless mode; the `include` value is still accepted | Documented with `include`. The run never got `encrypted_content`, with or without it: Claude's reasoning comes with a `signature` | Documented with `include`; without it: **pending** |
| Prompt caching for Claude | — | Top-level `cache_control`; `session_id`, else `prompt_cache_key`, keeps requests on one upstream | Automatic |
| Canonical error | `error.code` | Top-level `error_type`; the Responses `code` loses detail | `error.code` |
| No credits | 429 `insufficient_quota` | 402; also a 402 with `Retry-After` when requests in flight reserve the balance | 402 `insufficient_credits` |
| Charged cost in the response | No | `usage.cost`, in USD | `helpingio:cost.credits`, a string; 1 credit is 1 USD |
| Strict tool schema without `additionalProperties: false` | 400 | Accepted, in November and in December | 400 |

## Decision

What an app writes:

```ts
import { createChatHandler, openRouter } from '@boldare/askdare/next';

export const { GET, POST, DELETE, OPTIONS } = createChatHandler({
  bots: [support],
  conversations: postgresConversations(),
  provider: openRouter({
    // Copied from the docs' verified list; the library names no model.
    models: { 'anthropic/claude-haiku-5.5': { replies: 'after', promptCache: true } },
  }),
});
```

### 0. One general factory inside, one preset outside

**Recommended:** the general factory is `openResponses()`, and it stays internal in 0.9. `openRouter()` is a preset of it and the only public one.

- Internally it takes an `id`, the `baseURL`, the key's variable name, fixed headers, extra request fields, the classifier, the capabilities and the model map. A second provider is then data, not code.
- It becomes public when a second provider is verified (0.10 at the earliest). A public `openResponses({ baseURL })` today would read as a promise that any endpoint works, which ADR-0026 refused, and its classifier option would freeze as API with one user.
- The `id` also marks stored native items (reasoning, compaction), so an item written by one provider is never replayed to another, even for the same model.

### 1. Per handler, as `createChatHandler({ provider })`

**Recommended:** one optional `provider` per handler, OpenAI when it is absent. A site that needs both mounts two handlers on two base paths.

- `provider` has the opaque type `ModelProvider`: the app gets it from a factory and passes it on, and can't read or build one. No `openai` type shows.
- **How 0.10 extends it:** the option's type widens from `ModelProvider` to `ModelProvider | ((context) => ModelProvider | Promise<ModelProvider>)`. Widening what an option accepts breaks no caller. The key per bot needs nothing more, since `openRouter({ apiKey })` already takes one. The startup checks of decision 4 are therefore written as a function of one bot and one provider, so a resolver can run them when it first returns a provider.
- **Not per bot in `defineBot`:** a bot would carry a key and a vendor into the module that every other part imports, the task would join the queue for `bot/define-bot.ts`, and the resolver would then have to override the bot's own field. The model stays the bot's, as today.
- `openaiApiKey` together with `provider` is a `TypeError`: one of them would be silently unused.

### 2. Options of `openRouter()`

| Option | Default | Notes |
| --- | --- | --- |
| `apiKey` | `process.env.OPENROUTER_API_KEY` | Read on the first request, like `OPENAI_API_KEY`, so `next build` needs no key |
| `baseURL` | `https://openrouter.ai/api/v1` | For the EU address `https://eu.openrouter.ai/api/v1`, which needs a Business or Enterprise plan |
| `models` | `{}` | Decision 3 |
| `routing` | `{ zdr: true, dataCollection: 'deny' }` | Sent as `provider.zdr` and `provider.data_collection` with every request |
| `attribution` | none | `{ url, title }`, sent as `HTTP-Referer` and `X-OpenRouter-Title` |

- **Routing is strict by default.** `dataCollection: 'deny'` skips upstream providers that may train on prompts, and `zdr: true` those that keep them. Both can be relaxed (`zdr: false`, `dataCollection: 'allow'`), and the docs say what that gives up. Each verified model must have an upstream under the default. On 2026-12-22, OpenRouter listed two for Claude Haiku 5.5 and two for Claude Sonnet 5.6 (Google Vertex and Amazon Bedrock, not Anthropic itself), and 46 for GLM 5.3.
- **What `zdr: true` doesn't cover, and the docs must say:**
  - It still allows endpoints with "Safety Retention", which keep flagged content, unless the account is set to "ZDR only". No request field changes that. None of the listed endpoints for Haiku, Sonnet or GLM 5.3 has it; three of four for `openai/gpt-6.1-terra` do.
  - OpenRouter screens all traffic for child sexual abuse material, ZDR included, and may keep what it flags.
  - Its DPA says the ZDR routing is no guarantee of what an upstream does.
- **`require_parameters` is not sent with turns.** It drops every upstream that doesn't list each field, and the Claude endpoints don't list `parallel_tool_calls`. The grader sends it (decision 8).
- **Attribution is off by default,** although OpenRouter encourages it: `HTTP-Referer` creates a public page for the app on openrouter.ai. A company's private pilot shouldn't be published by a library default.

### 3. Model behavior in a map, copied from the docs

**Recommended:** `openRouter({ models: { [id]: { replies, promptCache, structuredOutputs } } })`, in server configuration.

| Key | Values | Default |
| --- | --- | --- |
| `replies` | `'after'`, `'before'`, `'off'` (ADR-0026 decision 6) | `'after'` |
| `promptCache` | `true` sends top-level `cache_control: { type: 'ephemeral' }` | `false` |
| `structuredOutputs` | `true` lets the model grade (decision 8) | `false` |

- A bot whose model isn't in the map runs with the defaults, and `createChatHandler` warns once: the model isn't configured for this provider, see the verified list. It is a warning because the library can't know what is verified without naming models.
- **Not on the bot's `model`:** these are facts about a model on a provider. In 0.10 the same bot may run on two, and the bot shouldn't need two sets.

### 4. What a profile refuses at startup

`createChatHandler` throws a `TypeError` (`[askdare] …`) naming the bot, the option and what to do. Nothing is silently dropped.

| Used with a profile | Why | The message's gist |
| --- | --- | --- |
| No `conversations`, or `openaiConversations()` | The profile is stateless (ADR-0024) | "needs a conversation store of your own, such as `postgresConversations()`" |
| `knowledge.vectorStoreId` | `file_search` is OpenAI's (ADR-0025) | "use `knowledge.index`" |
| `webSearch` | OpenAI's hosted tool (ADR-0038) | "not available on this provider" |
| `moderation` | OpenAI's endpoint | "use `onInput` and `onOutput`" |
| Voice input | OpenAI's transcription | "turn `voice` off" |
| `attachments` without `files` | They would go to OpenAI Files (ADR-0037) | "add a file store" |
| `limits.compactAt` | OpenRouter compacts only OpenAI models served by OpenAI or Azure, and drops the field for others (ADR-0029) | "bound conversations with `limits.maxTurns`" |
| `eval.serviceTier: 'flex'` | OpenAI's tier (ADR-0036) | "remove it" |
| `eval.grader` on a model without `structuredOutputs` | Decision 8 | "pick a model with structured outputs" |
| `model.reasoning.effort`, `model.verbosity` | Refused only if the profile doesn't list them (ADR-0036, decision 5) | "not supported on this provider" |

- **Model settings:** OpenRouter documents both and lists both for the Claude models. The profile lists only what the `settings` probe confirmed: `model.reasoning.effort` (below), not `model.verbosity`, which didn't change the length of Claude's answers.
- **Attachments with a file store** go inline, as ADR-0037 built them. The live smoke test read an image and a PDF on both Claude models, but GLM 5.3 takes text only, and the profile's capability holds for every model. So `attachments` stay refused until the model map can say it per model.
- **ADR-0029 decision 8's open question** (a compaction fallback) stays open. The verified models have windows of about a million tokens, and `maxTurns` bounds a conversation long before that.
- **Knowledge still reaches OpenAI:** `openaiEmbedder()` embeds each search query with `OPENAI_API_KEY`. An app that wants no OpenAI at all writes its own `Embedder`. The docs must say so, or "we moved to OpenRouter" is half true.

### 5. The error classifier

The profile's classifier runs before today's mapping. It reads the HTTP status and `error_type`, on the HTTP error and on an in-stream `response.failed` alike, and falls back to the message only where neither says enough.

| Signal | askdare error |
| --- | --- |
| 401 `authentication`; 403 `permission_denied` (a budget on the key included) | `bot_unavailable` |
| 403 where a guardrail on the key blocked the message's content (the error has `patterns` or `reasons`) | `content_blocked`: it concerns that message, not the setup. The patterns are never logged |
| 402 `payment_required` | `bot_unavailable` |
| 402 with `metadata.limit_source: 'openrouter_in_flight_budget'` | `upstream_error` with its `Retry-After`: it passes by itself |
| 404, or 400 with "not a valid model ID" | `bot_unavailable` |
| 503 because no upstream meets the routing | `bot_unavailable`, logged with a hint at `routing` |
| `context_length_exceeded`, or a 400 with a context-length message | `invalid_input` with `error.conversationTooLong` |
| `content_policy_violation`, `refusal` | `upstream_error` until the probe or o1 records one |
| 400 that refuses a field askdare sent | `bot_unavailable`, logged as a configuration error |
| 429, 5xx, `timeout` | As today, with `Retry-After` |

- **A message blocked by a guardrail doesn't stay in the way.** The provider checks earlier messages again, so when the turn's first model call is blocked, a developer note (`[askdare:blocked]`) is stored after the message, and later turns and compaction skip both. The history still shows the message. A block after a tool call leaves everything in place: the conversation then needs a new start.
- A 403 is no longer always about the key, so the log line says "key, budget or guardrail".
- The run recorded an unknown model (400, "… is not a valid model ID"), a bad key (401) and an overflow (400, "maximum context length is …", with or without `truncation: 'auto'`), without an `error_type`, so the message decides for the first and the last. 402, 429 and 503 are not provoked by the probes, so those rows rest on the docs.
- **`doctor`** on a profile checks that the key is set and valid (`GET /key`, free, which also returns the remaining limit), that each bot's model exists (`GET /models`, free), and that one small request routes under the profile's `routing` (a fraction of a cent). It warns when the key has no credit limit.

### 6. Usage and cost

**Recommended:** an optional `costUsd` on each step's report and on `ChatUsageReport`: what the provider says it charged, in US dollars. It is absent on OpenAI.

- A turn's `costUsd` on `onUsage` is set only when every model call of the turn reported one and none was retried, so it is never a partial sum. It is also absent for requests on the app's own upstream key (`is_byok`), where OpenRouter's figure leaves out the upstream's bill.
- **The admin records carry it, and the dashboard prefers it** over the app's `prices`. When some of a row's turns were stopped, failed or retried, the row keeps the known sum and the number of turns it doesn't cover, and the dashboard shows "at least X". A row without any reported cost uses `prices`, as today. This matters because an open-weight model has no single price: it depends on which upstream served the request. askdare still holds no price table.
- `dailyTokens` budgets keep counting tokens. A budget in money is a separate decision.
- **OpenTelemetry:** `gen_ai.provider.name` comes from the profile's `id` (`openai` or `openrouter`) instead of the constant.

### 7. Shared guards

- **`【…】` markers** are stripped in the stream mapper, on the server, so the React entry pays nothing. A marker can span two deltas, so the mapper holds text back from `【` until `】` or 200 characters, whichever comes first, and then releases what isn't a marker. It runs on profiles only: OpenAI's own citations are handled already.
- **A tool call written as text.** Issue #323 saw Claude Haiku write "[Tool call: get_current_time …]" when `tool_choice` was `'none'`. Since then the library adds a rule to the forced last step (`LAST_STEP_RULE`), for every provider. It is enough on Haiku, Sonnet and GLM: with it, each answered in text and none wrote a call. Without it, both Claude models answered nothing, and GLM at a low effort wrote its call into the answer. A model that still writes a call isn't verified. The library doesn't add a filter for it: guessing which brackets are a leaked call would eat real answers.
- **Strict schemas need no change.** Checked in code: `defineTool` and `httpTool` schemas are closed by the SDK's Zod helper, which throws on an open object, and `mcpTools` sends `strict: false` for a schema that isn't strict-compatible. So the 400 that helping.io and OpenAI return for an open strict schema can't be reached from an app.

### 8. The eval grader

**Recommended:** allowed on a profile only for a model with `structuredOutputs: true`; refused at startup otherwise. The grader's request adds `provider.require_parameters: true`, so OpenRouter can't route it to an upstream that ignores the schema. Under the strict routing that leaves Google Vertex for Haiku and Sonnet, since Bedrock doesn't list structured outputs.

It works on both Claude models (3 of 3 runs each, served by Google); GLM 5.3 kept the schema in 2 of 3, so its entry has no `structuredOutputs`. `readVerdicts` already treats output that misses the schema as "not graded", so a wrong entry costs a report, never a false pass.

### 9. The verified list, and the criteria for it

**Three models are verified on OpenRouter.** Our run of 2026-12-24, with the routing of decision 2, prompt caching on for the Claude models, and `reasoning.effort: 'low'` on GLM 5.3:

| | `anthropic/claude-haiku-5.5` | `anthropic/claude-sonnet-5.6` | `z-ai/glm-5.3` |
| --- | --- | --- | --- |
| Stream: events and usage the library reads | yes | yes | yes, without `cache_write_tokens` |
| Three calls in one step, valid arguments | yes | yes | yes |
| Turns finished, of 20 | 20 | 20 | 20 |
| `suggest_replies` after the answer, turns of 20 | 19 | 17 | 17 |
| Forced last step with our note: text, no call written as text | yes | yes | yes |
| The same without the note | empty answer | empty answer | a call written as text |
| Own reasoning and calls accepted back | yes | yes | yes |
| Input tokens from the cache, 20 turns | 93.5 % | 91.2 % | 92.9 % |
| First text, median of 20 turns | 0.9 s | 2.2 s | 0.5 s |
| Charged per turn | 0.0003 USD | 0.0059 USD | 0.0007 USD |
| Grader's schema kept, of 3 | 3 | 3 | 2, without an effort |
| Image and PDF | yes | yes | text only |
| `pnpm smoke openrouter` | 7 of 7, also with `low` | 7 of 7, also with `low` | 6 of 6, twice, without the image and PDF |

- **GLM 5.3 is verified with `reasoning: { effort: 'low' }` only.** At its own default it can spend the whole output limit on reasoning and write nothing: 4 of 4 requests at 1,024 output tokens (askdare's default limit) and 6 of 8 at 1,500 were empty, and of 8 at 4,000 one was cut off. At `low`, 8 of 8 finished within 1,024. The 20 turns of short support answers passed at both, so a conversation alone doesn't show the problem.
- **helping.io's row stays open** (no key).
- **Why these three:** Haiku passed in November and is the cheapest Claude; Sonnet is the step up in quality; GLM 5.3 is an open-weight model with many upstreams that keep nothing. `openai/gpt-oss-120b` failed in November and isn't run again.
- **The criteria** are in [Model providers](../providers.md) and apply to any provider that asks:
  1. our own run of the probes, with its date and numbers;
  2. a public data processing agreement and list of sub-processors;
  3. an option that keeps no conversation content at the provider;
  4. errors that map to the classifier;
  5. a live run in the release gate.
- **OpenRouter** meets all five; 2 and 3 on paper. Of the errors, 402, 403, 429 and 503 rest on its docs, since the probes don't provoke them.
- **helping.io doesn't meet 2 and 3 today,** whatever the run shows. Its DPA is available on request, not public, and its docs say that a response sent with `store: false` "is stored anyway". **Recommended:** run the probes and publish the numbers, don't list it in 0.9, and look again in 0.10 if those two change.
- **helping.io's stateful `/v1`** (`previous_response_id`, branching) is a third state mode, not a profile. It belongs to 0.10's task x1 (ADR-0047, reserved) and isn't decided here.

### 10. Public surface for ADR-0006

- From `./next`: `openRouter`, `OpenRouterOptions`, `OpenRouterModel` (the map's entry), `OpenRouterRouting`, and the opaque `ModelProvider`; the `provider` option of `createChatHandler`.
- `costUsd` on the step report, `ChatUsageReport`, `AdminTurnRecord` and the admin day rows (optional everywhere, so existing stores keep compiling).
- The variable `OPENROUTER_API_KEY`.
- Not public: `openResponses`, the classifier, the capabilities and `ModelGateway`.

## The vendor check

From public pages on 2026-12-22. "Not found" means no public page we read says so, not that it doesn't exist. This is a developer's reading, not legal advice.

| | OpenRouter | helping.io |
| --- | --- | --- |
| Company | OpenRouter, Inc., New York, USA | IMNS LLC, doing business as Helping.io, Wyoming, USA |
| Age | Started in early 2023, by its own account | Founding date not found. GitHub organisation created 2026-09-15; earliest blog post 2025-11-24 |
| DPA | [Public](https://openrouter.ai/assets/data-processing-agreement.pdf), updated 2026-12-02, effective 2027-01-10; the terms incorporate it. Includes EU standard contractual clauses and the UK addendum | On request by email; text not public |
| Sub-processors | [Public](https://trust.openrouter.ai), 17, all in the USA; 30 days' notice of new ones. Upstream model providers come on top, chosen by routing | [Public](https://helping.io/legal/subprocessors/): Render, Neon, Cloudflare, Stripe, Resend, Google Workspace, GitHub, Axiom, PostHog, Anthropic, OpenAI, Google, DeepInfra |
| Where data is processed | USA (Google Cloud). EU-only processing on Business and Enterprise plans | USA and elsewhere; an EU region: not found |
| Conversation content kept | Not stored unless the account opts in to logging. Generated output may be kept up to 48 hours unless turned off. A small sample of prompts is categorised anonymously | **Every response is stored**, at the stateless address too, until deleted; erased 30 days after deletion. Raw provider requests and responses are erased after 30 days |
| Upstream retention | Chosen per request with `zdr` and `data_collection`; see decision 2 for the gaps | Zero data retention with Anthropic or OpenAI: not found |
| Memory across conversations | None | On by default for requests that name a project folder, which askdare's never do; `helpingio-memory: off` turns it off |
| Logging at the intermediary | Request metadata: time, IP address, model, tokens | Request metadata at Axiom, IP address included; prompts not logged, by its own account |
| Certification | SOC 2 Type 2 | Not found |
| Security contact | `security.txt`, security@openrouter.ai, a private bug bounty | `security.txt`, security@helping.io, a published incident response page |
| Status page | [status.openrouter.ai](https://status.openrouter.ai) | A Statuspage at [helpingio.statuspage.io](https://helpingio.statuspage.io); no link to it found on the site or in the docs |
| Price against list price | The same per token; 5.5 % (at least 0.80 USD) on buying credits by card | The same per token for the models we compared; 5 % + 0.30 USD on buying credits |
| Rate limits that matter | A temporary limit per model on some paid models, for accounts that added credits only days ago; no fixed number found for the rest | 60 requests a minute per organisation, 20 per `safety_identifier` |

- **helping.io's 60 requests a minute** is about 20 to 30 answers a minute for a whole site, since a turn takes two or three calls.
- An OpenRouter help-centre result suggested that signing a DPA is for enterprise accounts, while the terms incorporate it for everyone. A team that needs a signed copy should ask first.

## Consequences

- An app moves a bot to Claude with one option and its own store, and learns at startup, not from a visitor, what it loses.
- The docs' list is the product promise, and it ages: OpenRouter's upstreams, prices and retention terms change without a release of ours. Each entry carries its date, and the release gate runs it again.
- The strict routing can make a model unavailable (503) when its last upstream without retention goes away. We prefer that to quietly sending conversations elsewhere.
- An intermediary sees every conversation in clear text. [THREAT_MODEL.md](../../THREAT_MODEL.md) says so (T51).
- `ModelProvider` is opaque, so a team with its own gateway can't plug it in before `openResponses` is public.

## What the run decided

The run in [`spikes/s6b-open-responses/`](../../spikes/s6b-open-responses/FINDINGS.md) on 2026-12-24 cost 0.55 USD, repeats and live tests included, under its 4.50 USD cap. It confirmed the recommendations above, and settled what they left open:

1. The table in decision 9.
2. `include` for encrypted reasoning makes no difference that we saw. The profile keeps sending it: every upstream accepts it, and one conversation per model is too little to drop it.
3. **`model.reasoning.effort` works, `model.verbosity` doesn't do what it says.** In five runs each on Haiku and Sonnet, `high` always spent reasoning tokens (15 to 422) and `low` never did. `verbosity: 'low'` and `'high'` left the answers' length within the spread of the default. So the profile lists the first and still refuses the second. Which models may grade: both Claude models.
4. The map values: `replies: 'after'` for all three; `promptCache` and `structuredOutputs` for the Claude models only.
5. The classifier recognizes all three recorded errors.

Still open: helping.io's run, and 402, 403, 429 and 503 on OpenRouter as they really arrive.

## Alternatives considered

- **`defineBot({ model: { provider } })`:** see decision 1.
- **A public `openResponses()` now:** see decision 0.
- **A provider named by a string and environment variables** (`ASKDARE_PROVIDER=openrouter`): no place for the model map or routing, and nothing to type-check.
- **Verified models in code:** refusing an unlisted model at startup would be safer than a warning, but the library would name models and need a release for each new one.
- **OpenRouter's routing left at its defaults:** cheaper and more available, but a visitor's messages could reach an upstream that keeps or trains on them, and the team would find out from a customer.
- **Listing helping.io with a warning:** the list would then mean "it works" for one provider and "it works and keeps nothing" for another.
- **Moderation through OpenAI beside a profile:** useful, but it needs a second key and sends messages to a second company. An app can call it from `onInput` today.

## Sources

Read on 2026-12-22.

- **OpenAI** (through the `openaiDeveloperDocs` MCP server): [reasoning without stored responses](https://developers.openai.com/api/docs/guides/reasoning#preserve-reasoning-without-stored-responses), [prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching), [function calling](https://developers.openai.com/api/docs/guides/function-calling), [structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [compaction](https://developers.openai.com/api/docs/guides/compaction), [error codes](https://developers.openai.com/api/docs/guides/error-codes), [your data](https://developers.openai.com/api/docs/guides/your-data), [safety best practices](https://developers.openai.com/api/docs/guides/safety-best-practices).
- **OpenRouter:** [Responses API](https://openrouter.ai/docs/api_reference/responses/overview), [its errors](https://openrouter.ai/docs/api_reference/responses/error-handling), [errors and debugging](https://openrouter.ai/docs/api_reference/errors-and-debugging), [prompt caching](https://openrouter.ai/docs/guides/best-practices/prompt-caching), [provider selection](https://openrouter.ai/docs/guides/routing/provider-selection), [zero data retention](https://openrouter.ai/docs/guides/features/zdr) and [the endpoints that have it](https://openrouter.ai/api/v1/endpoints/zdr), [structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs), [usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting), [app attribution](https://openrouter.ai/docs/app-attribution), [models and prices](https://openrouter.ai/api/v1/models), [terms](https://openrouter.ai/terms), [privacy](https://openrouter.ai/privacy), [trust centre](https://trust.openrouter.ai).
- **helping.io:** [stateful and stateless](https://docs.helping.io/gateway/stateful-vs-stateless/), [errors](https://docs.helping.io/gateway/errors/), [rate limits](https://docs.helping.io/billing/rate-limits/), [credits](https://docs.helping.io/billing/credits/), [models and prices](https://helping.io/models/), [privacy](https://helping.io/legal/privacy/), [sub-processors](https://helping.io/legal/subprocessors/).
