<!-- Generated from the repository's README.md by scripts/npm-readme.mjs. Don't edit. -->

# @boldare/askdare

[![askdare: an AI assistant for any website, in one script tag. A chat panel answers a question about a pricing plan with a list, a table and two cited sources.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-hero.png)](https://askdare.vercel.app)

<p align="center">
  An AI chatbot for any website, served by your Next.js app, on OpenAI or other models.<br>
  One route, one script tag, no database required.
</p>

<p align="center">
  <a href="https://askdare.vercel.app"><strong>Live demo</strong></a> ·
  <a href="https://askdare.vercel.app/deploy"><strong>Deploy in 5 minutes</strong></a> ·
  <a href="https://askdare.vercel.app/docs"><strong>Documentation</strong></a> ·
  <a href="https://www.npmjs.com/package/@boldare/askdare">npm</a> ·
  <a href="https://github.com/boldare/askdare/blob/main/packages/askdare/CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="https://github.com/boldare/askdare/actions/workflows/ci.yml"><img src="https://github.com/boldare/askdare/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@boldare/askdare"><img src="https://img.shields.io/npm/v/@boldare/askdare" alt="npm"></a>
  <a href="https://github.com/boldare/askdare/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
</p>

## Your chatbot in five minutes

**One-click deploy to Vercel.** Bring an OpenAI key, we'll do the rest.

No Next.js app yet? Deploy the [starter](https://github.com/boldare/askdare/blob/main/examples/starter): your own repository, your OpenAI key, no database and no code to write. [askdare.vercel.app/deploy](https://askdare.vercel.app/deploy) walks you through it and makes the `CHAT_SECRET` for you. [Heroku and the details](https://askdare.vercel.app/docs/deployment#one-click-deploy).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fboldare%2Faskdare%2Ftree%2Fmain%2Fexamples%2Fstarter&project-name=askdare-chat&repository-name=askdare-chat&env=OPENAI_API_KEY%2CCHAT_SECRET%2CASKDARE_MODEL%2CASKDARE_INSTRUCTIONS%2CASKDARE_GREETING&envDefaults=%7B%22ASKDARE_MODEL%22%3A%22gpt-6-luna%22%2C%22ASKDARE_INSTRUCTIONS%22%3A%22You%20are%20the%20assistant%20on%20our%20website.%20Answer%20briefly%20and%20politely.%20If%20you%20do%20not%20know%20something%2C%20say%20so.%22%2C%22ASKDARE_GREETING%22%3A%22Hi%21%20How%20can%20I%20help%3F%22%7D&envDescription=OPENAI_API_KEY%3A%20a%20key%20from%20a%20dedicated%20OpenAI%20project%20with%20a%20hard%20spend%20limit.%20CHAT_SECRET%3A%20at%20least%2032%20random%20characters%3B%20askdare.vercel.app%2Fdeploy%20makes%20one%20for%20you.%20ASKDARE_MODEL%3A%20a%20current%20OpenAI%20model%20your%20project%20may%20use.%20ASKDARE_INSTRUCTIONS%3A%20what%20the%20bot%20does%20and%20how%20it%20answers.%20ASKDARE_GREETING%3A%20the%20first%20message%20in%20the%20chat.&envLink=https%3A%2F%2Faskdare.vercel.app%2Fdeploy)

[![The one-click deploy in 19 seconds: from askdare.vercel.app to the /deploy page, where the CHAT_SECRET is made, then Vercel deploys the starter, and the new app's chat answers a question.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/deploy-flow.gif)](https://askdare.vercel.app/deploy)

## Three steps

[![How it works: install the package, run init, and paste one script tag on any website. The chat opens on the site from a launcher in the corner.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-how-it-works.png)](https://askdare.vercel.app/docs/getting-started)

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

**On a public site.** `CHAT_SECRET` never leaves your server: the browser gets only short-lived encrypted session tokens and never chooses the model, instructions or tools. `allowedOrigins` keeps other sites from embedding the chat, but it can't stop a script calling the API, so rate limits and daily token budgets per bot and per IP cap what anyone can spend. An optional Cloudflare Turnstile check and your OpenAI project's hard spend limit back them up. Go through the [going-public checklist](https://askdare.vercel.app/docs/going-public) before you launch.

**In production.** For production, we recommend keeping conversations in your own store, such as Postgres with `@boldare/askdare-postgres`, so that the model provider keeps none of them. See [Own your data](https://askdare.vercel.app/docs/own-your-data). The starter and `init` keep conversations at OpenAI with no database, which is fine to start with.

**[Getting started](https://askdare.vercel.app/docs/getting-started)** takes you from an empty app to a working chat in about 15 minutes.

Or [try it first, in five minutes](#your-chatbot-in-five-minutes), without your own app.

## What you get

[![What it does: answers from your documents with citations, your own tools, images and PDFs, voice input, and secure by default. Forms and leads, your team answering in the chat from Slack or the admin console, and a console with costs, ratings, leads and handoffs. Also React, the AI SDK and AG-UI, MCP tools, HubSpot and Zendesk, tests for answers, prompt versions, your own Postgres, models from Anthropic and on OpenRouter, and seven languages.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-features.png)](https://askdare.vercel.app/#features)

- **It answers and acts:** from [your documents](https://askdare.vercel.app/docs/knowledge-base), with its sources, and with [your own tools](https://askdare.vercel.app/docs/tools), [MCP servers](https://askdare.vercel.app/docs/tools#tools-from-an-mcp-server) and [cards](https://askdare.vercel.app/docs/react#tool-cards). Visitors can send [images and PDFs](https://askdare.vercel.app/docs/attachments), [dictate](https://askdare.vercel.app/docs/voice-input) or click a [reply](https://askdare.vercel.app/docs/reply-options).
- **It brings in your team:** [forms and leads](https://askdare.vercel.app/docs/forms), [handoff to a person](https://askdare.vercel.app/docs/handoff), [live chat](https://askdare.vercel.app/docs/handoff#live-chat) from Slack or the admin console, and tickets in [HubSpot](https://askdare.vercel.app/docs/handoff#hubspot) and [Zendesk](https://askdare.vercel.app/docs/handoff#zendesk).
- **It fits your site:** [one script tag](https://askdare.vercel.app/docs/embedding), [React components](https://askdare.vercel.app/docs/react), or your own chat on the [AI SDK](https://askdare.vercel.app/docs/ai-sdk) or [AG-UI](https://askdare.vercel.app/docs/ag-ui). Four [themes](https://askdare.vercel.app/docs/themes), seven [languages](https://askdare.vercel.app/docs/texts), [WCAG 2.2 AA](https://askdare.vercel.app/docs/accessibility).
- **You stay in control:** an [admin console](https://askdare.vercel.app/docs/admin) ([open the demo](https://askdare.vercel.app/demo-console)), [tests for the answers](https://askdare.vercel.app/docs/eval), [prompt versions](https://askdare.vercel.app/docs/prompt-versions), [guardrails](https://askdare.vercel.app/docs/guardrails), limits and budgets, [your own Postgres](https://askdare.vercel.app/docs/own-your-data), and [models beyond OpenAI](https://askdare.vercel.app/docs/providers): Claude from Anthropic, or others through OpenRouter.

**New in 0.10:** Claude straight from Anthropic, a provider and a fallback model per bot, live chat answered in the admin console, and your own words for when nobody is available. [What's new](https://askdare.vercel.app/docs/whats-new) has the rest.

## Themes

[![Four themes, light and dark, or your own: the welcome screens of Halo, Aura in dark mode, Sage, Care, and BLDR, a custom theme in Boldare's style.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-themes.png)](https://askdare.vercel.app/#themes)

Pick a theme, set your brand's colors, or restyle any part with your own CSS, the way BLDR does. Switch between them on the [website](https://askdare.vercel.app/#themes), then read [Themes](https://askdare.vercel.app/docs/themes) and [Styling](https://askdare.vercel.app/docs/styling).

## Documentation

The guides are on [askdare.vercel.app/docs](https://askdare.vercel.app/docs), with search and a chat that answers from them. They also ship in the package, so they match the version you installed.

- **Start here:** [Getting started](https://askdare.vercel.app/docs/getting-started) · [Configuration](https://askdare.vercel.app/docs/configuration) · [Add-ons](https://askdare.vercel.app/docs/add-ons) · [Troubleshooting](https://askdare.vercel.app/docs/troubleshooting)
- **See it work:** [live examples and recipes](https://askdare.vercel.app/examples)
- **Before you launch:** [Going-public checklist](https://askdare.vercel.app/docs/going-public) · [Deployment](https://askdare.vercel.app/docs/deployment) · [Privacy](https://askdare.vercel.app/docs/privacy) · [Compliance](https://askdare.vercel.app/docs/compliance)
- **Under the hood:** [Threat model](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md) · [Design decisions](https://askdare.vercel.app/docs/adr)
- **AI coding agents:** [`llms.txt`](https://github.com/boldare/askdare/blob/main/llms.txt) and the [`askdare` skill](https://github.com/boldare/askdare/blob/main/skills/askdare/SKILL.md), both in the package ([how to use them](https://askdare.vercel.app/docs/getting-started#working-with-an-ai-coding-agent))

Coming from `@boldare/openai-assistant`? It stopped working when OpenAI shut down the Assistants API, and askdare is its successor: see [Migrating](https://askdare.vercel.app/docs/migrating-from-openai-assistant).

## Packages

| Package | What it is |
| --- | --- |
| [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare) | The library: bots, the chat route, the embeddable chat and the CLI |
| [`@boldare/askdare-upstash`](https://www.npmjs.com/package/@boldare/askdare-upstash) | Rate limits, budgets and answer resume shared by every server instance, and an admin store, in Upstash Redis |
| [`@boldare/askdare-otel`](https://www.npmjs.com/package/@boldare/askdare-otel) | OpenTelemetry spans for every chat turn, following the GenAI conventions |
| [`@boldare/askdare-postgres`](https://www.npmjs.com/package/@boldare/askdare-postgres) | Conversations, a pgvector knowledge index and an admin store in your own Postgres |
| [`@boldare/askdare-admin`](https://www.npmjs.com/package/@boldare/askdare-admin) | The admin dashboard: cost, ratings, unanswered questions, leads, handoffs and conversation reviews, inside the admin console |
| [`@boldare/askdare-s3`](https://www.npmjs.com/package/@boldare/askdare-s3) | Visitors' attachments in your own bucket on AWS S3, Cloudflare R2 or MinIO, instead of OpenAI Files |
| [`@boldare/askdare-mcp`](https://www.npmjs.com/package/@boldare/askdare-mcp) | Tools from a remote MCP server, with askdare as the client: an allowlist, approval for tools that may write, fingerprints checked by `doctor` |
| [`@boldare/askdare-hubspot`](https://www.npmjs.com/package/@boldare/askdare-hubspot) | Each handoff to a person as a HubSpot ticket, associated with the visitor's contact, answered by email |
| [`@boldare/askdare-zendesk`](https://www.npmjs.com/package/@boldare/askdare-zendesk) | Each handoff to a person as a Zendesk ticket, with the visitor as requester, answered by email |
| [`@boldare/askdare-slack`](https://www.npmjs.com/package/@boldare/askdare-slack) | Live chat in a Slack thread after a handoff: your team answers the visitor from Slack and ends the chat with a ✅ |
| [`@boldare/askdare-ai-sdk`](https://www.npmjs.com/package/@boldare/askdare-ai-sdk) | askdare's backend behind the Vercel AI SDK's `useChat`: a transport for a chat built with the AI SDK, AI Elements or assistant-ui |
| [`@boldare/askdare-ag-ui`](https://www.npmjs.com/package/@boldare/askdare-ag-ui) | askdare's backend behind AG-UI clients: an agent for assistant-ui's AG-UI runtime or CopilotKit |
| [`@boldare/askdare-anthropic`](https://www.npmjs.com/package/@boldare/askdare-anthropic) | Bots on Claude, straight from Anthropic's API with its official SDK: text, tools, reply options, attachments, knowledge, the eval grader, prompt caching and `doctor` |

## Requirements

Node.js 22, 24 or 26, Next.js 16 with the App Router on the Node.js runtime, React 19 and zod 4.1 or later ([support matrix](https://askdare.vercel.app/docs/support)).

---

[Contributing](https://github.com/boldare/askdare/blob/main/CONTRIBUTING.md) · [Security policy](https://github.com/boldare/askdare/blob/main/SECURITY.md) · [MIT license](https://github.com/boldare/askdare/blob/main/LICENSE) · Made by [Boldare](https://www.boldare.com)
