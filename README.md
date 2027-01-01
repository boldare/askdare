[![askdare: an AI assistant for any website, in one script tag. A chat panel answers a question about a pricing plan with a list, a table and two cited sources.](.github/assets/askdare-hero.png)](https://askdare.vercel.app)

<p align="center">
  An AI chatbot for any website, served by your Next.js app, on OpenAI or other models.<br>
  One route, one script tag, no database required.
</p>

<p align="center">
  <a href="https://askdare.vercel.app"><strong>Live demo</strong></a> ·
  <a href="https://askdare.vercel.app/deploy"><strong>Deploy in 5 minutes</strong></a> ·
  <a href="https://askdare.vercel.app/docs"><strong>Documentation</strong></a> ·
  <a href="https://www.npmjs.com/package/@boldare/askdare">npm</a> ·
  <a href="packages/askdare/CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="https://github.com/boldare/askdare/actions/workflows/ci.yml"><img src="https://github.com/boldare/askdare/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@boldare/askdare"><img src="https://img.shields.io/npm/v/@boldare/askdare" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

## Your chatbot in five minutes

**One-click deploy to Vercel.** Bring an OpenAI key, we'll do the rest.

No Next.js app yet? Deploy the [starter](examples/starter): your own repository, your OpenAI key, no database and no code to write. [askdare.vercel.app/deploy](https://askdare.vercel.app/deploy) walks you through it and makes the `CHAT_SECRET` for you. [Heroku and the details](docs/deployment.md#one-click-deploy).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fboldare%2Faskdare%2Ftree%2Fmain%2Fexamples%2Fstarter&project-name=askdare-chat&repository-name=askdare-chat&env=OPENAI_API_KEY%2CCHAT_SECRET%2CASKDARE_MODEL%2CASKDARE_INSTRUCTIONS%2CASKDARE_GREETING&envDefaults=%7B%22ASKDARE_MODEL%22%3A%22gpt-6-luna%22%2C%22ASKDARE_INSTRUCTIONS%22%3A%22You%20are%20the%20assistant%20on%20our%20website.%20Answer%20briefly%20and%20politely.%20If%20you%20do%20not%20know%20something%2C%20say%20so.%22%2C%22ASKDARE_GREETING%22%3A%22Hi%21%20How%20can%20I%20help%3F%22%7D&envDescription=OPENAI_API_KEY%3A%20a%20key%20from%20a%20dedicated%20OpenAI%20project%20with%20a%20hard%20spend%20limit.%20CHAT_SECRET%3A%20at%20least%2032%20random%20characters%3B%20askdare.vercel.app%2Fdeploy%20makes%20one%20for%20you.%20ASKDARE_MODEL%3A%20a%20current%20OpenAI%20model%20your%20project%20may%20use.%20ASKDARE_INSTRUCTIONS%3A%20what%20the%20bot%20does%20and%20how%20it%20answers.%20ASKDARE_GREETING%3A%20the%20first%20message%20in%20the%20chat.&envLink=https%3A%2F%2Faskdare.vercel.app%2Fdeploy)

[![The one-click deploy in 19 seconds: from askdare.vercel.app to the /deploy page, where the CHAT_SECRET is made, then Vercel deploys the starter, and the new app's chat answers a question.](.github/assets/deploy-flow.gif)](https://askdare.vercel.app/deploy)

## Three steps

[![How it works: install the package, run init, and paste one script tag on any website. The chat opens on the site from a launcher in the corner.](.github/assets/askdare-how-it-works.png)](https://askdare.vercel.app/docs/getting-started)

In a Next.js 16 app:

```bash
npm install @boldare/askdare zod
npx @boldare/askdare init
```

`init` writes the chat route, a bot to start from and `.env.local`, and adds the chat to your layout. Put your OpenAI key and model in `.env.local`, run the app, and the chat is there. The bot is a few lines you own:

```ts
// askdare.config.ts
import { defineBot } from '@boldare/askdare';

export const bots = [
  defineBot({
    id: 'support',
    model: process.env.ASKDARE_MODEL ?? '',
    instructions: 'You answer questions about our product. If you do not know, say so.',
    security: { allowedOrigins: ['https://www.example.com'] },
    widget: { theme: 'aura', greeting: 'Hi! How can I help?' },
  }),
];
```

**On a public site.** `CHAT_SECRET` never leaves your server: the browser gets only short-lived encrypted session tokens and never chooses the model, instructions or tools. `allowedOrigins` keeps other sites from embedding the chat, but it can't stop a script calling the API, so rate limits and daily token budgets per bot and per IP cap what anyone can spend. An optional Cloudflare Turnstile check and your OpenAI project's hard spend limit back them up. Go through the [going-public checklist](docs/going-public.md) before you launch.

**In production.** For production, we recommend keeping conversations in your own store, such as Postgres with `@boldare/askdare-postgres`, so that the model provider keeps none of them. See [Own your data](docs/own-your-data.md). The starter and `init` keep conversations at OpenAI with no database, which is fine to start with.

**[Getting started](docs/getting-started.md)** takes you from an empty app to a working chat in about 15 minutes.

Or [try it first, in five minutes](#your-chatbot-in-five-minutes), without your own app.

## What you get

[![What it does: answers from your documents with citations, your own tools, images and PDFs, voice input, and secure by default. Forms and leads, your team answering in the chat from Slack or the admin console, and a console with costs, ratings, leads and handoffs. Also React, the AI SDK and AG-UI, MCP tools, HubSpot and Zendesk, tests for answers, prompt versions, your own Postgres, models from Anthropic and on OpenRouter, and seven languages.](.github/assets/askdare-features.png)](https://askdare.vercel.app/#features)

- **It answers and acts:** from [your documents](docs/knowledge-base.md), with its sources, and with [your own tools](docs/tools.md), [MCP servers](docs/tools.md#tools-from-an-mcp-server) and [cards](docs/react.md#tool-cards). Visitors can send [images and PDFs](docs/attachments.md), [dictate](docs/voice-input.md) or click a [reply](docs/reply-options.md).
- **It brings in your team:** [forms and leads](docs/forms.md), [handoff to a person](docs/handoff.md), [live chat](docs/handoff.md#live-chat) from Slack or the admin console, and tickets in [HubSpot](docs/handoff.md#hubspot) and [Zendesk](docs/handoff.md#zendesk).
- **It fits your site:** [one script tag](docs/embedding.md), [React components](docs/react.md), or your own chat on the [AI SDK](docs/ai-sdk.md) or [AG-UI](docs/ag-ui.md). Four [themes](docs/themes.md), seven [languages](docs/texts.md), [WCAG 2.2 AA](docs/accessibility.md).
- **You stay in control:** an [admin console](docs/admin.md) ([open the demo](https://askdare.vercel.app/demo-console)), [tests for the answers](docs/eval.md), [prompt versions](docs/prompt-versions.md), [guardrails](docs/guardrails.md), limits and budgets, [your own Postgres](docs/own-your-data.md), and [models beyond OpenAI](docs/providers.md): Claude from Anthropic, or others through OpenRouter.

**New in 0.10:** Claude straight from Anthropic, a provider and a fallback model per bot, live chat answered in the admin console, and your own words for when nobody is available. [What's new](docs/whats-new.md) has the rest.

## Themes

[![Four themes, light and dark, or your own: the welcome screens of Halo, Aura in dark mode, Sage, Care, and BLDR, a custom theme in Boldare's style.](.github/assets/askdare-themes.png)](https://askdare.vercel.app/#themes)

Pick a theme, set your brand's colors, or restyle any part with your own CSS, the way BLDR does. Switch between them on the [website](https://askdare.vercel.app/#themes), then read [Themes](docs/themes.md) and [Styling](docs/styling.md).

## Documentation

The guides are on [askdare.vercel.app/docs](https://askdare.vercel.app/docs), with search and a chat that answers from them. They also ship in the package, so they match the version you installed.

- **Start here:** [Getting started](docs/getting-started.md) · [Configuration](docs/configuration.md) · [Add-ons](docs/add-ons.md) · [Troubleshooting](docs/troubleshooting.md)
- **See it work:** [live examples and recipes](https://askdare.vercel.app/examples)
- **Before you launch:** [Going-public checklist](docs/going-public.md) · [Deployment](docs/deployment.md) · [Privacy](docs/privacy.md) · [Compliance](docs/compliance.md)
- **Under the hood:** [Threat model](THREAT_MODEL.md) · [Design decisions](docs/adr/README.md)
- **AI coding agents:** [`llms.txt`](llms.txt) and the [`askdare` skill](skills/askdare/SKILL.md), both in the package ([how to use them](docs/getting-started.md#working-with-an-ai-coding-agent))

Coming from `@boldare/openai-assistant`? It stopped working when OpenAI shut down the Assistants API, and askdare is its successor: see [Migrating](docs/migrating-from-openai-assistant.md).

## Packages

| Package | What it is |
| --- | --- |
| [`@boldare/askdare`](packages/askdare) | The library: bots, the chat route, the embeddable chat and the CLI |
| [`@boldare/askdare-upstash`](packages/askdare-upstash) | Rate limits, budgets and answer resume shared by every server instance, and an admin store, in Upstash Redis |
| [`@boldare/askdare-otel`](packages/askdare-otel) | OpenTelemetry spans for every chat turn, following the GenAI conventions |
| [`@boldare/askdare-postgres`](packages/askdare-postgres) | Conversations, a pgvector knowledge index and an admin store in your own Postgres |
| [`@boldare/askdare-admin`](packages/askdare-admin) | The admin dashboard: cost, ratings, unanswered questions, leads, handoffs and conversation reviews, inside the admin console |
| [`@boldare/askdare-s3`](packages/askdare-s3) | Visitors' attachments in your own bucket on AWS S3, Cloudflare R2 or MinIO, instead of OpenAI Files |
| [`@boldare/askdare-mcp`](packages/askdare-mcp) | Tools from a remote MCP server, with askdare as the client: an allowlist, approval for tools that may write, fingerprints checked by `doctor` |
| [`@boldare/askdare-hubspot`](packages/askdare-hubspot) | Each handoff to a person as a HubSpot ticket, associated with the visitor's contact, answered by email |
| [`@boldare/askdare-zendesk`](packages/askdare-zendesk) | Each handoff to a person as a Zendesk ticket, with the visitor as requester, answered by email |
| [`@boldare/askdare-slack`](packages/askdare-slack) | Live chat in a Slack thread after a handoff: your team answers the visitor from Slack and ends the chat with a ✅ |
| [`@boldare/askdare-ai-sdk`](packages/askdare-ai-sdk) | askdare's backend behind the Vercel AI SDK's `useChat`: a transport for a chat built with the AI SDK, AI Elements or assistant-ui |
| [`@boldare/askdare-ag-ui`](packages/askdare-ag-ui) | askdare's backend behind AG-UI clients: an agent for assistant-ui's AG-UI runtime or CopilotKit |
| [`@boldare/askdare-anthropic`](packages/askdare-anthropic) | Bots on Claude, straight from Anthropic's API with its official SDK: text, tools, reply options, attachments, knowledge, the eval grader, prompt caching and `doctor` |

## Requirements

Node.js 22, 24 or 26, Next.js 16 with the App Router on the Node.js runtime, React 19 and zod 4.1 or later ([support matrix](docs/support.md)).

---

[Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [MIT license](LICENSE) · Made by [Boldare](https://www.boldare.com)
