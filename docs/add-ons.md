# Add-ons

`@boldare/askdare` works on its own. Each add-on is a package of its own that connects it to one service or library, so your app installs only what it uses.

| You want to… | Package | Guide |
| --- | --- | --- |
| **Run bots on another model** | | |
| Run bots on Claude, straight from Anthropic's API | [`@boldare/askdare-anthropic`](../packages/askdare-anthropic) | [Its README](../packages/askdare-anthropic/README.md) |
| **Bring in your team** | | |
| Answer visitors live from a Slack thread | [`@boldare/askdare-slack`](../packages/askdare-slack) | [Live chat: Slack](handoff.md#slack) |
| Turn a request for a person into a HubSpot ticket | [`@boldare/askdare-hubspot`](../packages/askdare-hubspot) | [Handoff: HubSpot](handoff.md#hubspot) |
| Turn a request for a person into a Zendesk ticket | [`@boldare/askdare-zendesk`](../packages/askdare-zendesk) | [Handoff: Zendesk](handoff.md#zendesk) |
| **Connect your systems and your interface** | | |
| Use the tools of a remote MCP server | [`@boldare/askdare-mcp`](../packages/askdare-mcp) | [Tools from an MCP server](tools.md#tools-from-an-mcp-server) |
| Keep your AI SDK chat (`useChat`) | [`@boldare/askdare-ai-sdk`](../packages/askdare-ai-sdk) | [AI SDK UI](ai-sdk.md) |
| Keep your AG-UI chat (assistant-ui, CopilotKit) | [`@boldare/askdare-ag-ui`](../packages/askdare-ag-ui) | [AG-UI](ag-ui.md) |
| **Keep the data yourself** | | |
| Keep conversations, documents and admin records in your Postgres | [`@boldare/askdare-postgres`](../packages/askdare-postgres) | [Own your data](own-your-data.md) |
| Keep visitors' files in your own bucket | [`@boldare/askdare-s3`](../packages/askdare-s3) | [Attachments: your own storage](attachments.md#in-your-own-storage) |
| **Run it** | | |
| Share limits, budgets and resumed answers between server instances | [`@boldare/askdare-upstash`](../packages/askdare-upstash) | [Deployment](deployment.md) |
| See costs, ratings, leads and handoffs over time | [`@boldare/askdare-admin`](../packages/askdare-admin) | [Admin console and dashboard](admin.md) |
| Trace every chat turn with OpenTelemetry | [`@boldare/askdare-otel`](../packages/askdare-otel) | [Observability](observability.md) |

Models of other companies through OpenRouter need no add-on: see [Model providers](providers.md).

**Update the add-ons together with `@boldare/askdare`.** Each one names the core versions it works with as a peer dependency, so your package manager warns about a pair that doesn't fit. A service without an add-on is a function of yours: [`onHandoff`](handoff.md#both-or-your-own) and [`onLead`](forms.md) for your team's tools, and [your own store](custom-store.md) for data.
