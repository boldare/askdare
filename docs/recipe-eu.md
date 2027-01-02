# Keeping chat data in the EU

This recipe is for operators who must keep chat data in the EU. It names the setup that keeps each part of askdare in an EU region, what each model route covers and what still leaves the region. It describes settings and isn't legal advice: see [Compliance](compliance.md) for what the law asks of you. The vendor facts below were read on 2026-12-26. Check them again before you rely on them. Only one route gets setup steps: OpenAI's EU endpoint with your own store.

## The parts

| Part | In the EU with | What to know |
| --- | --- | --- |
| Conversations | `postgresConversations()` on a database in an EU region | Never the default `openaiConversations()`. OpenAI's residency page doesn't list `/v1/conversations`, which keeps its data until it is deleted. See [Own your data](own-your-data.md#2-keep-conversations-in-postgres) |
| Knowledge | `pgvectorIndex()` in the same database, with `openaiEmbedder()` on the EU endpoint | An OpenAI vector store in the EU project is stored in Europe but not processed there |
| Attachments | A file store on a bucket in an EU region, such as `s3Files()` | You choose the bucket's region when you create it. Set `region` to it, since `s3Files()` defaults to `us-east-1`. OpenAI Files in the EU project are stored in Europe but not processed there. Image input in Europe needs OpenAI's additional approval. See [Attachments](attachments.md#in-your-own-storage) |
| Rate limits and budgets | `upstashStore()` on an Upstash database in an EU region, or your own [`RateLimitStore` on Postgres](custom-store.md#rate-limit-store) | The in-memory default stays in each instance |
| Resume | `upstashTurnLog()` in an EU region | It holds the text of answers being written, for a few minutes. See [Privacy](privacy.md#turn-log) |
| Admin store | `postgresAdminStore()` or `upstashAdminStore()`, in an EU region | See [Admin](admin.md#1-choose-an-admin-store) |
| The app | The region your host runs its functions and keeps its logs in | askdare never logs message contents ([Privacy](privacy.md#logs)), but your host's request logs hold IP addresses |
| Existing conversations | Copied when you ask for it, with `importOnReturn()` or `npx @boldare/askdare migrate conversations` ([Own your data](own-your-data.md#bring-existing-conversations-along)) | The originals stay at OpenAI until you delete them, such as with `--delete-source`. Their messages can be read by their ID even after that ([Privacy](privacy.md#what-deleting-does-at-openai)). Moving to the EU doesn't take them out |

Choose a region in the EU for each of these. Which regions each vendor offers is yours to check.

## The model

| Route | In Europe, by the vendor's docs | Tested with askdare |
| --- | --- | --- |
| OpenAI, EU project | Stored and processed in Europe for responses, embeddings, moderation and transcription. Files and vector stores are stored there but not processed there | In part, on 2026-11-26 |
| Azure OpenAI | Data Zone deployments in the EU are processed in EU member nations | Not tested with askdare |
| A local model (Ollama) | Wherever you run it. Its docs name no region. Responses runs stateless only | Not tested with askdare |
| OpenRouter's EU address | Providers in Europe, the UK and Switzerland included | Not tested with askdare |
| Anthropic directly | No EU option | Nothing to test |

### OpenAI, EU project

- **The vendor's docs** ([data residency](https://developers.openai.com/api/docs/guides/data-residency), read on 2026-12-26): the base URL `https://eu.api.openai.com/v1` serves the EEA and Switzerland. Only eligible organizations get it. OpenAI's sales team makes an organization eligible and gives no criteria. You choose the region when you create a project, it needs a key of that project, and it can't be changed later. `/v1/responses` (file search and web search included), `/v1/chat/completions`, `/v1/embeddings`, `/v1/moderations` and `/v1/audio/transcriptions` are stored and processed in Europe. The GPT-6 family is listed for Responses in Europe. Fast mode isn't available there for GPT-6 Astra and GPT-6 Sol. `/v1/files`, `/v1/vector_stores` and file uploads are stored in Europe but not processed there. `/v1/conversations` is in neither table.
- **Tested with askdare:** in part, on 2026-11-26. `OPENAI_BASE_URL` sends askdare's requests to `eu.api.openai.com`, and a key from a Global project gets 401. A full run with a key from an EU project: not run yet (2026-12-26).
- **A test needs** a key from a project created in the EU region.
- **Don't count on** every organization getting it, or on image input without OpenAI's additional approval. System data stays outside residency: account, billing, usage statistics, metadata and the schema of structured output. Prices aren't the global ones: regional processing costs 10 % more for models released on or after 2026-03-05 ([pricing](https://developers.openai.com/api/docs/pricing), read on 2026-12-26).

### Azure OpenAI

- **The vendor's docs** (Microsoft Foundry, read on 2026-12-26): the [Data Zone Standard table](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability) for Europe marks eight GPT-6 models: GPT-6 Astra, Luna and Sol, GPT-6.1 Sol and Terra, GPT-6.2 Astra and Sol, and GPT-6.3 Astra. A Data Zone deployment in the EU is processed in any EU member nation. Data at rest stays in the resource's geography. The [Responses how-to](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses) shows `store: false` with encrypted reasoning on the `/openai/v1/` address.
- **Tested with askdare:** Not tested with askdare. askdare has no Azure profile, and this page gives no setup steps.
- **A test needs** the probes of [S6b](https://github.com/boldare/askdare/blob/main/spikes/s6b-open-responses/FINDINGS.md), then a live run on a resource in the EU.
- **Don't count on** Global deployments, which are processed in any region where the model is deployed. Or on attachments through Azure's files: the file purpose `user_data` isn't supported, so use a file store. Or on a given model in a given region: check the table. Dictation and moderation weren't checked. Flagged prompts may be stored for human review in the resource's geography ([data privacy](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy)).

### A local model (Ollama)

- **The vendor's docs** ([OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility), read on 2026-12-26): `/v1/responses` since 0.13.3, stateless only. Its supported fields don't list `store` or `tool_choice`, which askdare's turns send.
- **Tested with askdare:** Not tested with askdare. [ADR-0026](adr/0026-provider-path.md) lists local servers as not verified, and this page gives no setup steps.
- **A test needs** a machine that runs a capable model with tools, and the probes of [S6b](https://github.com/boldare/askdare/blob/main/spikes/s6b-open-responses/FINDINGS.md).
- **Don't count on** quality or speed. Or on nothing leaving the machine: askdare hasn't checked where an install sends requests, and Ollama also has a cloud endpoint, `https://ollama.com/v1`.

### OpenRouter's EU address

- **The vendor's docs** ([in-region routing](https://openrouter.ai/docs/guides/features/in-region-routing), read on 2026-12-26): `https://eu.openrouter.ai/api/v1`, on the Business and Enterprise plans, with the same key. Prompts are decrypted in the EU and sent only to providers in Europe, which here includes the UK and Switzerland. A request fails when no eligible provider serves the model. Files and web fetch are refused on this address. Account, billing, security and abuse-monitoring records may be handled in the US.
- **Tested with askdare:** Not tested with askdare. The address goes in `openRouter()`'s [`baseURL` option](providers.md#options).
- **A test needs** a key on a Business or Enterprise plan.
- **Don't count on** the default address keeping data in Europe, or on providers only in the EU.

### Anthropic directly

- **The vendor's docs** ([data residency](https://platform.claude.com/docs/en/manage-claude/data-residency), read on 2026-12-26): inference runs `global` or `us`, and data at rest is `us` only. There is no EU option.
- **Tested with askdare:** nothing to test.
- **Don't count on** another way to Claude in askdare 0.10. It has no route through Amazon Bedrock or Google Cloud (ADR-0047, decision 4).

## Set it up with OpenAI's EU endpoint

1. **An EU project at OpenAI**, and a key of that project. What the region covers is in [Regional OpenAI endpoints](deployment.md#regional-openai-endpoints).
2. **Set `OPENAI_API_KEY` and `OPENAI_BASE_URL=https://eu.api.openai.com/v1`** wherever the app, `kb sync` and `doctor` run. Leave `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` unset.
3. **Use a model the region processes.**
4. **Move conversations, then knowledge,** with [Own your data](own-your-data.md), steps 1 to 3, on a database in an EU region. To copy the conversations you have, give the old project's key and address, since `OPENAI_BASE_URL` now points at the EU: `openaiConversations({ apiKey, baseURL: 'https://api.openai.com/v1' })` for `importOnReturn()`, or `ASKDARE_SOURCE_OPENAI_API_KEY` and `ASKDARE_SOURCE_OPENAI_BASE_URL` for the command.
5. **Keep attachments in a bucket in an EU region,** with `region` set to the bucket's region ([Attachments](attachments.md#in-your-own-storage)).
6. **Put limits, resume and the admin store in an EU region** ([Deployment](deployment.md), [Admin](admin.md#1-choose-an-admin-store)).
7. **A key in code:** `openai({ apiKey })` for a bot or a `services` entry takes no base URL from the environment, so pass `baseURL: 'https://eu.api.openai.com/v1'` too. Without it, its requests go to the global endpoint. `openaiEmbedder()` reads `OPENAI_BASE_URL` unless you pass `baseURL`.
8. **Send a first message.** A key from a project outside the region gets 401 (tested on 2026-11-26, see [Troubleshooting](troubleshooting.md#the-assistant-is-unavailable)).

The route, with every store in an EU region:

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { postgresAdminStore, postgresConversations } from '@boldare/askdare-postgres';
import { s3Files } from '@boldare/askdare-s3';
import { upstashStore, upstashTurnLog } from '@boldare/askdare-upstash';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots, // a bot with knowledge uses pgvectorIndex() (Own your data, step 3)
  conversations: postgresConversations(), // DATABASE_URL, a database in an EU region
  files: {
    store: s3Files({
      bucket: process.env.S3_BUCKET ?? '',
      region: process.env.S3_REGION, // the bucket's region, us-east-1 when unset
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
      },
    }),
  },
  limits: { store: upstashStore() },
  resume: { log: upstashTurnLog() },
  admin: { store: postgresAdminStore() },
});
```

## What still leaves the EU

- **OpenAI's system data:** account, billing, usage statistics, metadata and the schema of structured output. Residency doesn't cover it.
- **The processing of OpenAI Files and vector stores,** if you use them. They are stored in Europe but not processed there.
- **Old conversations at OpenAI.** The originals stay where they are until you delete them, also once they are copied, and their messages can be read by their ID even after that.
- **A `services` entry or `openaiEmbedder()` with a key or address of its own.** It goes where those point.
- **Everyone in [Subprocessors](privacy.md#subprocessors) you turn on:** handoff receivers, Slack, HubSpot, Zendesk, `onLead`, MCP servers, Cloudflare for the human check, error monitoring and tracing. Also your own hooks and tools, such as `onTranscript`. Their region is yours to check.

An EU project doesn't bring Zero Data Retention or Modified Abuse Monitoring. Each is a separate approval at OpenAI ([your data](https://developers.openai.com/api/docs/guides/your-data), read on 2026-12-26). Without them, OpenAI keeps abuse logs for up to 30 days. With either, it still scans image and file inputs for child sexual abuse material and keeps what it flags for manual review.

## What was tested

- **2026-11-26:** `OPENAI_BASE_URL` sends askdare's requests to `eu.api.openai.com`, and a key from a Global project gets 401 on `/v1/responses` and `/v1/conversations`. A unit test checks that the client takes its base URL from `OPENAI_BASE_URL`.
- **Not run yet (2026-12-26):** a full run with a key from an EU project ([Live testing](live-testing.md#against-a-regional-endpoint)). Its result goes here and in [Deployment](deployment.md#regional-openai-endpoints), with its date.
- **Not tested with askdare (2026-12-26):** Azure OpenAI, a local model and OpenRouter's EU address.

## Sources

- OpenAI, [data residency](https://developers.openai.com/api/docs/guides/data-residency), read on 2026-12-26
- OpenAI, [your data](https://developers.openai.com/api/docs/guides/your-data), read on 2026-12-26
- OpenAI, [pricing](https://developers.openai.com/api/docs/pricing), read on 2026-12-26
- Microsoft, [region availability of models sold directly by Azure](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability), read on 2026-12-26
- Microsoft, [Responses API in Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses), read on 2026-12-26
- Microsoft, [data, privacy and security for Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy), read on 2026-12-26
- OpenRouter, [in-region routing](https://openrouter.ai/docs/guides/features/in-region-routing), read on 2026-12-26
- OpenRouter, [OpenRouter for business in the EU](https://openrouter.ai/business/eu), read on 2026-12-26
- Ollama, [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility), read on 2026-12-26
- Anthropic, [data residency](https://platform.claude.com/docs/en/manage-claude/data-residency), read on 2026-12-26
