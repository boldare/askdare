[![askdare: an AI assistant for any website, in one script tag. A chat panel answers a question about a pricing plan with a list, a table and two cited sources.](.github/assets/askdare-hero.png)](https://askdare.vercel.app)

<p align="center">
  An AI chatbot for any website, served by your Next.js app on the official OpenAI SDK.<br>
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

[![What it does: answers from your documents with citations, your own tools, images and PDFs, voice input, secure by default, the chat inside your own page with React, thumbs-up and thumbs-down ratings of answers, observability with OpenTelemetry, and chat events for analytics. Also clickable answers suggested by the model, reply options from your tools, switching the chat's language from the page, a one-click deploy, tool cards drawn by your own React components, your own page inside the widget, and texts per language. New in 0.5: guardrails with OpenAI moderation and your own rules, a human check with Cloudflare Turnstile, seven built-in languages, and WCAG 2.2 AA. No database.](.github/assets/askdare-features.png)](https://askdare.vercel.app/#features)

[Knowledge base](docs/knowledge-base.md) · [Tools](docs/tools.md) · [Tool cards](docs/react.md#tool-cards) · [Reply options](docs/reply-options.md) · [Attachments](docs/attachments.md) · [Voice input](docs/voice-input.md) · [The chat inside your page (React)](docs/react.md) · [Your own page in the widget](docs/embedding.md#your-own-page-in-the-iframe) · [Answer ratings](docs/feedback.md) · [Handoff to a person](docs/handoff.md) · [Forms and leads](docs/forms.md) · [Admin console and dashboard](docs/admin.md) · [Testing answers](docs/eval.md) · [Prompt versions](docs/prompt-versions.md) · [Tools from an MCP server](docs/tools.md#tools-from-an-mcp-server) · [Launcher greeting](docs/embedding.md#a-greeting-and-an-unread-badge) · [Observability](docs/observability.md) · [Chat events](docs/events.md) · [Guardrails](docs/guardrails.md) · [Human check](docs/configuration.md#human-check) · [Accessibility](docs/accessibility.md) · [Own your data](docs/own-your-data.md) · [Security](THREAT_MODEL.md)

**New in 0.9, more ways in:**

- **Live chat with a person, from Slack**: after a handoff, your team answers the visitor in the same chat window from a Slack thread while the bot stays silent, and a ✅ ends the chat. Turn it on with `handoff.live` in `defineBot` and `slackLiveChannel()` from the new [`@boldare/askdare-slack`](packages/askdare-slack), or write a live channel for another tool. See [Live chat](docs/handoff.md#live-chat).
- **Tickets in HubSpot and Zendesk**: each request for a person becomes a ticket, with `hubspotHandoff()` from the new [`@boldare/askdare-hubspot`](packages/askdare-hubspot) or `zendeskHandoff()` from the new [`@boldare/askdare-zendesk`](packages/askdare-zendesk). It is one-way: your team answers the visitor by email. See [HubSpot](docs/handoff.md#hubspot) and [Zendesk](docs/handoff.md#zendesk).
- **AI transparency, on by default**: answers the model wrote are marked as AI-generated for software, with no change for visitors, and the bot is told to say it is an AI when a visitor asks. `transparency` in `defineBot` turns either off. See [Transparency](docs/configuration.md#transparency) and [Compliance](docs/compliance.md#marking-of-generated-content).
- **Looks switched at runtime**: up to 8 more looks per bot in `widget.themes`, switched with `askdare('configure', { theme, colorScheme })` or the `theme` prop in React. The conversation goes on, so the chat can follow your site's own dark-mode switch. See [Themes](docs/themes.md#several-looks-for-one-bot).
- **Your own chat UI on askdare's backend**: `askdareTransport()` from the new [`@boldare/askdare-ai-sdk`](packages/askdare-ai-sdk) for the AI SDK's `useChat`, and `AskdareAgent` from the new [`@boldare/askdare-ag-ui`](packages/askdare-ag-ui) for AG-UI clients such as assistant-ui's AG-UI runtime and CopilotKit. See [AI SDK UI](docs/ai-sdk.md) and [AG-UI](docs/ag-ui.md).
- **Bots on OpenRouter**: `provider: openRouter()` in `createChatHandler` runs your bots on models of other companies behind one key, such as Claude. It needs a conversation store of your own, and by default messages go only to upstream providers that neither keep them nor train on them. Our live tests passed on three models. See [Model providers](docs/providers.md).
- **Tests that skip unchanged cases**: `askdare eval` reports a case from the baseline, at no cost, when neither the case nor the bot's configuration changed; `--all` runs every case. See [Unchanged cases](docs/eval.md#unchanged-cases).
- **Form limits**: how many forms a visitor or an IP address may send per minute and per day are now settings of the bot. See [Limits](docs/configuration.md#limits).

**New in 0.8, quality and reach:**

- **Testing answers**: `npx @boldare/askdare eval` runs test cases from `evals/*.eval.json` against your running app, with checks for facts, citations, handoffs, forms and tools, a 3-run baseline and per-case regressions, exit codes for CI, and optional graded checks from a grader model you pick. The console's new **Tests** view runs them too, and drafts a case from a 👎 answer. See [Testing answers](docs/eval.md).
- **Prompt versions and A/B tests**: named versions of a bot's instructions in `defineBot`, a split of new conversations by visitor, `version` on every report and admin record, compared in the dashboard and with `askdare eval --version`. See [Prompt versions](docs/prompt-versions.md).
- **More tools**: `httpTool` calls one endpoint of your own API behind a fixed URL template; web search as a fallback when your documents have nothing (off by default); the visitor approves a tool call in the chat before it runs; and tools from a remote MCP server with the new [`@boldare/askdare-mcp`](packages/askdare-mcp). Remote calls have their own limits. See [Tools](docs/tools.md) and [Web search](docs/knowledge-base.md#web-search-as-a-fallback).
- **Attachments in your own storage**: with your own conversation store and a file store, such as `s3Files()` from the new [`@boldare/askdare-s3`](packages/askdare-s3) (AWS S3, Cloudflare R2 or MinIO), visitors' files stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI. See [Attachments](docs/attachments.md#in-your-own-storage).
- **Model settings**: reasoning effort and verbosity next to the model ID, checked by `doctor` against the model. See [Configuration](docs/configuration.md#model-settings).
- **The console for teams**: roles (`viewer`, `reviewer`, `developer`, `owner`) and a scope to some bots, and an owner deletes a conversation for a deletion request. See [Admin](docs/admin.md#roles) and the [read-only demo console](https://askdare.vercel.app/demo-console).

**New in 0.7, support-grade:**

- **Handoff to a person**: a "Talk to a person" button and a `handoff` tool the model calls when it can't help, with `webhookHandoff()` (signed with Standard Webhooks) or `emailHandoff()` delivering the request. It is one-way: a person from your team answers the visitor by email. Outside your office hours, the handoff's form takes a message instead. See [Handoff](docs/handoff.md).
- **Forms in the chat**: `defineForm` with text, email, phone, select, textarea and consent fields, validated on the server and drawn by the widget with no code on your site. Each sent form goes to your `onLead`, and its values reach the model only for the fields you mark. See [Forms](docs/forms.md).
- **Admin console and dashboard**: a console at `/api/chat/admin`, off by default, with each bot's configuration, `doctor`, a playground and conversation reviews, signed in with `ADMIN_SECRET` or an identity token. Records live in an admin store (memory, Postgres or Upstash), and the new [`@boldare/askdare-admin`](packages/askdare-admin) adds a dashboard: cost per bot, day and model, ratings, unanswered questions, leads and handoffs. Deleting a conversation deletes its records. See [Admin](docs/admin.md).

  [![The admin console in 31 seconds, for the site's owner rather than visitors: signing in, a bot's configuration, doctor checking every bot, a question in the playground, a conversation with a lead form and a handoff, and the dashboard.](.github/assets/admin-console.gif)](docs/admin.md)

- **A greeting next to the launcher and an unread badge**: `widget.launcherGreeting` invites visitors after a few seconds, and answers that arrive while the chat is closed are counted on the launcher. See [Embedding](docs/embedding.md#a-greeting-and-an-unread-badge).

## Themes

[![Four themes, light and dark, or your own: the welcome screens of Halo, Aura in dark mode, Sage, Care, and BLDR, a custom theme in Boldare's style.](.github/assets/askdare-themes.png)](https://askdare.vercel.app/#themes)

Pick a theme, set your brand's colors, or restyle any part with your own CSS, the way BLDR does. Switch between them on the [website](https://askdare.vercel.app/#themes), then read [Themes](docs/themes.md) and [Styling](docs/styling.md).

## Documentation

The guides are on [askdare.vercel.app/docs](https://askdare.vercel.app/docs), with search and a chat that answers from them. The same pages are in [`docs/`](docs/), and they ship in the package, so they match the version you installed.

- **Start:** [Getting started](docs/getting-started.md) · [Embedding the chat](docs/embedding.md) · [Command line](docs/cli.md)
- **Features:** [Knowledge base](docs/knowledge-base.md) · [Tools](docs/tools.md) · [Tool cards](docs/react.md#tool-cards) · [Reply options](docs/reply-options.md) · [Attachments](docs/attachments.md) · [Voice input](docs/voice-input.md) · [Signed-in visitors](docs/identity.md) · [Handoff to a person](docs/handoff.md) · [Forms and leads](docs/forms.md)
- **Look and language:** [Themes](docs/themes.md) · [Styling](docs/styling.md) · [Texts](docs/texts.md) · [The chat inside your page (React)](docs/react.md) · [AI SDK UI](docs/ai-sdk.md) · [AG-UI](docs/ag-ui.md)
- **Going live:** [Deployment](docs/deployment.md) · [Own your data](docs/own-your-data.md) · [Going-public checklist](docs/going-public.md) · [Guardrails](docs/guardrails.md) · [Costs](docs/costs.md) · [Observability](docs/observability.md) · [Chat events](docs/events.md) · [Answer ratings](docs/feedback.md) · [Prompt versions](docs/prompt-versions.md) · [Testing answers](docs/eval.md) · [Admin console and dashboard](docs/admin.md) · [Privacy](docs/privacy.md) · [Compliance](docs/compliance.md) · [Accessibility](docs/accessibility.md)
- **Reference:** [Configuration](docs/configuration.md) · [Model providers](docs/providers.md) · [Troubleshooting](docs/troubleshooting.md) · [Support matrix](docs/support.md) · [Wire protocol](docs/protocol.md) · [Custom stores](docs/custom-store.md)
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

---

[Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md) · [MIT license](LICENSE) · Made by [Boldare](https://www.boldare.com)
