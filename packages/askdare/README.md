# @boldare/askdare

[![askdare: an AI assistant for any website, in one script tag. A chat panel answers a question about a pricing plan with a list, a table and two cited sources.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-hero.png)](https://askdare.vercel.app)

**Dare to ask.** An AI chatbot for any website, served by your Next.js app on the official OpenAI SDK. One route, one script tag, no database required.

**[Live demo](https://askdare.vercel.app)** · **[Deploy in 5 minutes](https://askdare.vercel.app/deploy)** · **[Documentation](https://askdare.vercel.app/docs)** · [GitHub](https://github.com/boldare/askdare) · [Changelog](https://github.com/boldare/askdare/blob/main/packages/askdare/CHANGELOG.md)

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

**[Getting started](https://askdare.vercel.app/docs/getting-started)** takes you from an empty app to a working chat in about 15 minutes.

## What you get

[![What it does: answers from your documents with citations, your own tools, images and PDFs, voice input, secure by default, the chat inside your own page with React, thumbs-up and thumbs-down ratings of answers, observability with OpenTelemetry, and chat events for analytics. Also clickable answers suggested by the model, reply options from your tools, switching the chat's language from the page, a one-click deploy, tool cards drawn by your own React components, your own page inside the widget, and texts per language. New in 0.5: guardrails with OpenAI moderation and your own rules, a human check with Cloudflare Turnstile, seven built-in languages, and WCAG 2.2 AA. No database.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-features.png)](https://askdare.vercel.app/#features)

[Knowledge base](https://askdare.vercel.app/docs/knowledge-base) · [Tools](https://askdare.vercel.app/docs/tools) · [Tool cards](https://askdare.vercel.app/docs/react#tool-cards) · [Reply options](https://askdare.vercel.app/docs/reply-options) · [Attachments](https://askdare.vercel.app/docs/attachments) · [Voice input](https://askdare.vercel.app/docs/voice-input) · [The chat inside your page (React)](https://askdare.vercel.app/docs/react) · [Your own page in the widget](https://askdare.vercel.app/docs/embedding#your-own-page-in-the-iframe) · [Answer ratings](https://askdare.vercel.app/docs/feedback) · [Handoff to a person](https://askdare.vercel.app/docs/handoff) · [Forms and leads](https://askdare.vercel.app/docs/forms) · [Admin console and dashboard](https://askdare.vercel.app/docs/admin) · [Launcher greeting](https://askdare.vercel.app/docs/embedding#a-greeting-and-an-unread-badge) · [Guardrails](https://askdare.vercel.app/docs/guardrails) · [Accessibility](https://askdare.vercel.app/docs/accessibility) · [Own your data](https://askdare.vercel.app/docs/own-your-data) · [Security](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md)

**New in 0.9, more ways in:**

- **Live chat with a person, from Slack**: after a handoff, your team answers the visitor in the same chat window from a Slack thread while the bot stays silent, and a ✅ ends the chat. Turn it on with `handoff.live` in `defineBot` and `slackLiveChannel()` from the new [`@boldare/askdare-slack`](https://www.npmjs.com/package/@boldare/askdare-slack), or write a live channel for another tool. See [Live chat](https://askdare.vercel.app/docs/handoff#live-chat).
- **Tickets in HubSpot and Zendesk**: each request for a person becomes a ticket, with `hubspotHandoff()` from the new [`@boldare/askdare-hubspot`](https://www.npmjs.com/package/@boldare/askdare-hubspot) or `zendeskHandoff()` from the new [`@boldare/askdare-zendesk`](https://www.npmjs.com/package/@boldare/askdare-zendesk). It is one-way: your team answers the visitor by email. See [HubSpot](https://askdare.vercel.app/docs/handoff#hubspot) and [Zendesk](https://askdare.vercel.app/docs/handoff#zendesk).
- **AI transparency, on by default**: answers the model wrote are marked as AI-generated for software, with no change for visitors, and the bot is told to say it is an AI when a visitor asks. `transparency` in `defineBot` turns either off. See [Transparency](https://askdare.vercel.app/docs/configuration#transparency) and [Compliance](https://askdare.vercel.app/docs/compliance#marking-of-generated-content).
- **Looks switched at runtime**: up to 8 more looks per bot in `widget.themes`, switched with `askdare('configure', { theme, colorScheme })` or the `theme` prop in React. The conversation goes on, so the chat can follow your site's own dark-mode switch. See [Themes](https://askdare.vercel.app/docs/themes#several-looks-for-one-bot).
- **Your own chat UI on askdare's backend**: `askdareTransport()` from the new [`@boldare/askdare-ai-sdk`](https://www.npmjs.com/package/@boldare/askdare-ai-sdk) for the AI SDK's `useChat`, and `AskdareAgent` from the new [`@boldare/askdare-ag-ui`](https://www.npmjs.com/package/@boldare/askdare-ag-ui) for AG-UI clients such as assistant-ui's AG-UI runtime and CopilotKit. See [AI SDK UI](https://askdare.vercel.app/docs/ai-sdk) and [AG-UI](https://askdare.vercel.app/docs/ag-ui).
- **Bots on OpenRouter**: `provider: openRouter()` in `createChatHandler` runs your bots on models of other companies behind one key, such as Claude. It needs a conversation store of your own, and by default messages go only to upstream providers that neither keep them nor train on them. Our live tests passed on three models. See [Model providers](https://askdare.vercel.app/docs/providers).
- **Tests that skip unchanged cases**: `askdare eval` reports a case from the baseline, at no cost, when neither the case nor the bot's configuration changed; `--all` runs every case. See [Unchanged cases](https://askdare.vercel.app/docs/eval#unchanged-cases).
- **Form limits**: how many forms a visitor or an IP address may send per minute and per day are now settings of the bot. See [Limits](https://askdare.vercel.app/docs/configuration#limits).

**New in 0.8, quality and reach:**

- **Testing answers**: `npx @boldare/askdare eval` runs test cases from `evals/*.eval.json` against your running app, with checks for facts, citations, handoffs, forms and tools, a 3-run baseline and per-case regressions, exit codes for CI, and optional graded checks from a grader model you pick. The console's new **Tests** view runs them too, and drafts a case from a 👎 answer. See [Testing answers](https://askdare.vercel.app/docs/eval).
- **Prompt versions and A/B tests**: named versions of a bot's instructions in `defineBot`, a split of new conversations by visitor, `version` on every report and admin record, compared in the dashboard and with `askdare eval --version`. See [Prompt versions](https://askdare.vercel.app/docs/prompt-versions).
- **More tools**: `httpTool` calls one endpoint of your own API behind a fixed URL template; web search as a fallback when your documents have nothing (off by default); the visitor approves a tool call in the chat before it runs; and tools from a remote MCP server with the new [`@boldare/askdare-mcp`](https://www.npmjs.com/package/@boldare/askdare-mcp). Remote calls have their own limits. See [Tools](https://askdare.vercel.app/docs/tools) and [Web search](https://askdare.vercel.app/docs/knowledge-base#web-search-as-a-fallback).
- **Attachments in your own storage**: with your own conversation store and a file store, such as `s3Files()` from the new [`@boldare/askdare-s3`](https://www.npmjs.com/package/@boldare/askdare-s3) (AWS S3, Cloudflare R2 or MinIO), visitors' files stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI. See [Attachments](https://askdare.vercel.app/docs/attachments#in-your-own-storage).
- **Model settings**: reasoning effort and verbosity next to the model ID, checked by `doctor` against the model. See [Configuration](https://askdare.vercel.app/docs/configuration#model-settings).
- **The console for teams**: roles (`viewer`, `reviewer`, `developer`, `owner`) and a scope to some bots, and an owner deletes a conversation for a deletion request. See [Admin](https://askdare.vercel.app/docs/admin#roles) and the [read-only demo console](https://askdare.vercel.app/demo-console).

## Themes

[![Four themes, light and dark, or your own: the welcome screens of Halo, Aura in dark mode, Sage, Care, and BLDR, a custom theme in Boldare's style.](https://raw.githubusercontent.com/boldare/askdare/main/.github/assets/askdare-themes.png)](https://askdare.vercel.app/#themes)

Pick a theme, set your brand's colors, or restyle any part with your own CSS, the way BLDR does. Switch between them on the [website](https://askdare.vercel.app/#themes), then read [Themes](https://askdare.vercel.app/docs/themes) and [Styling](https://askdare.vercel.app/docs/styling).

## Documentation

The guides are on [askdare.vercel.app/docs](https://askdare.vercel.app/docs), with search. They also ship in this package, in `node_modules/@boldare/askdare/docs/`, so they match the version you installed.

- **Start:** [Getting started](https://askdare.vercel.app/docs/getting-started) · [Embedding the chat](https://askdare.vercel.app/docs/embedding) · [Command line](https://askdare.vercel.app/docs/cli)
- **Look and language:** [Themes](https://askdare.vercel.app/docs/themes) · [Styling](https://askdare.vercel.app/docs/styling) · [Texts](https://askdare.vercel.app/docs/texts) · [The chat inside your page (React)](https://askdare.vercel.app/docs/react)
- **Going live:** [Deployment](https://askdare.vercel.app/docs/deployment) · [Own your data](https://askdare.vercel.app/docs/own-your-data) · [Going-public checklist](https://askdare.vercel.app/docs/going-public) · [Guardrails](https://askdare.vercel.app/docs/guardrails) · [Costs](https://askdare.vercel.app/docs/costs) · [Observability](https://askdare.vercel.app/docs/observability) · [Chat events](https://askdare.vercel.app/docs/events) · [Answer ratings](https://askdare.vercel.app/docs/feedback) · [Handoff to a person](https://askdare.vercel.app/docs/handoff) · [Forms and leads](https://askdare.vercel.app/docs/forms) · [Admin console and dashboard](https://askdare.vercel.app/docs/admin) · [Privacy](https://askdare.vercel.app/docs/privacy) · [Compliance](https://askdare.vercel.app/docs/compliance) · [Accessibility](https://askdare.vercel.app/docs/accessibility)
- **Reference:** [Configuration](https://askdare.vercel.app/docs/configuration) · [Troubleshooting](https://askdare.vercel.app/docs/troubleshooting) · [Support matrix](https://askdare.vercel.app/docs/support)
- **AI coding agents:** `llms.txt` and the `askdare` skill ship in the package ([how to use them](https://askdare.vercel.app/docs/getting-started#working-with-an-ai-coding-agent))

## Add-ons

| Package | What it adds |
| --- | --- |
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

## Requirements

Node.js 22, 24 or 26, Next.js 16 with the App Router on the Node.js runtime, React 19 and zod 4.1 or later.

## License

MIT © [Boldare](https://www.boldare.com)
