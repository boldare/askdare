# Examples

The live ones are together on [askdare.vercel.app/examples](https://askdare.vercel.app/examples).

Each guide explains one feature. These recipes put several together for a real use case: the goal, the askdare features it combines, the code, and what to change for your own system. The code of each recipe is in [`site/recipes/`](../site/recipes), where the site's build typechecks it. It runs on made-up data in memory, so you can read it without a shop or an API key, and replace that data with your own. Three recipes differ: the travel desk calls real APIs, which need no key, the MCP recipe is this site's own docs chat, on DeepWiki's public MCP server, with its code in [`site/deepwiki.ts`](../site/deepwiki.ts), and the EU recipe is a setup of stores and endpoints, with no code in `site/recipes/`.

| Recipe | For | Combines |
| --- | --- | --- |
| [Order status for a signed-in customer](recipe-order-status.md) | Shops | [Identity](identity.md) in a tool, an order card, [reply options](reply-options.md), [handoff](handoff.md) |
| [Booking a consultation](recipe-booking.md) | Services, agencies | A slots tool with a card, the times as reply options, a [form](forms.md) that books in `onLead` |
| [A product page assistant](recipe-product-page.md) | Shops, SaaS pricing pages | Page context with the product the page shows, product cards in the [React](react.md) chat |
| [Handoff to Slack, leads to a CRM](recipe-slack-crm.md) | Support and sales teams | `webhookHandoff` to a small route that posts to Slack, `onLead` to a CRM's form API. For a two-way chat from Slack, use [`@boldare/askdare-slack`](handoff.md#slack) |
| [Chat events in your analytics](recipe-analytics.md) | Marketing | [Chat events](events.md) to GA4 or Plausible, from the script tag or React |
| [Answers from your code, through MCP](recipe-mcp.md) | Teams with an MCP server (a CRM, a ticket system, docs) | [`mcpTools`](tools.md#tools-from-an-mcp-server) with one allowed tool and a pinned fingerprint, remote call limits, `doctor` in CI |
| [Travel desk](recipe-travel-desk.md) | Hotels, travel agencies, venues | The weather from MET Norway summarized per day and public holidays from OpenHolidays, both real APIs with a cache and a credit, the time and the exchange rate, and a table booking with the free times as reply options and a form |
| [Keeping chat data in the EU](recipe-eu.md) | Sites that must keep chat data in the EU | OpenAI's EU endpoint, [your own store](own-your-data.md), a [file store](attachments.md#in-your-own-storage), shared limits and resume, and what each model route covers |

## Mission Control: an app to clone

[Mission Control](https://askdare.vercel.app/examples/space) is a live bot on this site, for anyone who wants to see tools at work: where the ISS is, the next rocket launches and NASA's picture of the day, as cards with reply options, on real data from wheretheiss.at, The Space Devs and NASA. [`examples/mission-control`](../examples/mission-control) is the same bot as an app of your own, with your OpenAI key and no other key, so you can change a tool and see its card change:

```bash
npx create-next-app --example https://github.com/boldare/askdare/tree/main/examples/mission-control my-mission-control
```

Its README covers the variables, the APIs' terms, limits and credits, the cache in memory and what to use instead when you deploy, and a first exercise.

## Your own interface

Both run on this site with its demo bot:

- **[AI SDK UI](https://askdare.vercel.app/examples/ai-sdk)** (teams on the Vercel AI SDK): the demo bot behind `useChat` with [`@boldare/askdare-ai-sdk`](ai-sdk.md), drawn with the site's own components in AI Elements' shape: sources, a tool card, reply options, forms, handoff and an approval card, with the AI notice, safe Markdown and a live region in the page's own code. Its source is in [`site/app/(site)/examples/ai-sdk/`](../site/app/(site)/examples/ai-sdk).
- **[AG-UI](https://askdare.vercel.app/examples/ag-ui)** (teams on an AG-UI client): the demo bot behind assistant-ui's AG-UI runtime with `AskdareAgent` from [`@boldare/askdare-ag-ui`](ag-ui.md), drawn with assistant-ui's unstyled primitives: sources, a tool card, reply options, forms, handoff and approvals as interrupts, with the AI notice, safe Markdown and a live region in the page's own code. Its source is in [`site/app/(site)/examples/ag-ui/`](../site/app/(site)/examples/ag-ui).

## Before you copy

- **The recipes are not bots this site serves.** Each one defines its own bot, route and page, as your app would. The live examples on this site are the demo on the home page, Mission Control, the AI SDK UI page, the AG-UI page and the docs chat.
- **Every recipe needs the chat route** from [Getting started](getting-started.md): `bot.ts` stands for your `askdare.config.ts`, and `route.ts` for `app/api/chat/[...path]/route.ts`.
- **Tools take who the visitor is from `identity`,** never from the model's arguments ([Tools](tools.md#rules)). The recipes that look up a person's data show how.
