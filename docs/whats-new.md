# What's new

The larger changes of each release, newest first. Every change, fixes included, is in the [changelog](../packages/askdare/CHANGELOG.md). Update the add-ons together with `@boldare/askdare`.

## 0.10: open models, and live chat without Slack

**Upgrading with Postgres:** run `npx askdare-postgres migrate` before you deploy, also when you use none of this. Without it, conversations can't be deleted and the admin store records no turns.

- **Claude, straight from Anthropic**: `provider: anthropic()` from the new [`@boldare/askdare-anthropic`](../packages/askdare-anthropic), with your own tools, attachments, your own knowledge index and graded tests. It needs a conversation store of your own. See [Claude from Anthropic](providers.md#claude-from-anthropic).
- **A provider and a key per bot**: `provider` in `createChatHandler` can be a function, `services` keeps voice and moderation on OpenAI for a bot that runs elsewhere, and `fallback` names a model that answers when the bot's own is down. See [Model providers](providers.md#a-provider-and-a-key-per-bot).
- **Live chat from the admin console**: your team answers visitors in the console's Live view, without Slack or beside it, with a notice of each new chat. Turn it on with `admin.console.live`, and choose with `handoff.live.answerIn` where each bot's chats are answered. With `admin.console.live.settings`, the team pauses live chat and changes its waiting times and words in the console, without a deploy. See [Admin](admin.md).
- **You decide what happens while nobody is available**: your own words, another form, a link, or no offer of a person at all, also after a live chat that nobody joined. See [While nobody is available](handoff.md#while-nobody-is-available).
- **More from Slack**: `slackAvailability()` offers a live chat only while people you choose are active in Slack, and `handoff.live.wholeConversation` posts the conversation from its first message in the thread. See [The whole conversation](handoff.md#the-whole-conversation).
- **Times on messages**: a separator for each day and one time under each group of messages, in the console and in the visitor's chat. The visitor's chat shows them on a live chat's messages by default. `widget.times` sets where and how, or turns them off. See [Message times](styling.md#message-times).
- **Moving conversations out of OpenAI**: `askdare migrate conversations` copies them into your own store, and `importOnReturn()` copies each one when its visitor comes back. See [`migrate conversations`](cli.md#migrate-conversations).
- **A guide to keeping chat data in the EU**: what each part and model route covers, and what still leaves the region. See [Keeping chat data in the EU](recipe-eu.md).

## 0.9: more ways in

- **Live chat with a person, from Slack**: after a handoff, your team answers the visitor in the same chat window from a Slack thread while the bot stays silent, and a ✅ ends the chat. Turn it on with `handoff.live` in `defineBot` and `slackLiveChannel()` from the new [`@boldare/askdare-slack`](../packages/askdare-slack), or write a live channel for another tool. See [Live chat](handoff.md#live-chat).
- **Tickets in HubSpot and Zendesk**: each request for a person becomes a ticket, with `hubspotHandoff()` from the new [`@boldare/askdare-hubspot`](../packages/askdare-hubspot) or `zendeskHandoff()` from the new [`@boldare/askdare-zendesk`](../packages/askdare-zendesk). It is one-way: your team answers the visitor by email. See [HubSpot](handoff.md#hubspot) and [Zendesk](handoff.md#zendesk).
- **AI transparency, on by default**: answers the model wrote are marked as AI-generated for software, with no change for visitors, and the bot is told to say it is an AI when a visitor asks. `transparency` in `defineBot` turns either off. See [Transparency](configuration.md#transparency) and [Compliance](compliance.md#marking-of-generated-content).
- **Looks switched at runtime**: up to 8 more looks per bot in `widget.themes`, switched with `askdare('configure', { theme, colorScheme })` or the `theme` prop in React. The conversation goes on, so the chat can follow your site's own dark-mode switch. See [Themes](themes.md#several-looks-for-one-bot).
- **Your own chat UI on askdare's backend**: `askdareTransport()` from the new [`@boldare/askdare-ai-sdk`](../packages/askdare-ai-sdk) for the AI SDK's `useChat`, and `AskdareAgent` from the new [`@boldare/askdare-ag-ui`](../packages/askdare-ag-ui) for AG-UI clients such as assistant-ui's AG-UI runtime and CopilotKit. See [AI SDK UI](ai-sdk.md) and [AG-UI](ag-ui.md).
- **Bots on OpenRouter**: `provider: openRouter()` in `createChatHandler` runs your bots on models of other companies behind one key, such as Claude. It needs a conversation store of your own, and by default messages go only to upstream providers that neither keep them nor train on them. Our live tests passed on three models. See [Model providers](providers.md).
- **Tests that skip unchanged cases**: `askdare eval` reports a case from the baseline, at no cost, when neither the case nor the bot's configuration changed; `--all` runs every case. See [Unchanged cases](eval.md#unchanged-cases).
- **Form limits**: how many forms a visitor or an IP address may send per minute and per day are now settings of the bot. See [Limits](configuration.md#limits).

## 0.8: quality and reach

- **Testing answers**: `npx @boldare/askdare eval` runs test cases from `evals/*.eval.json` against your running app, with checks for facts, citations, handoffs, forms and tools, a 3-run baseline and per-case regressions, exit codes for CI, and optional graded checks from a grader model you pick. The console's new **Tests** view runs them too, and drafts a case from a 👎 answer. See [Testing answers](eval.md).
- **Prompt versions and A/B tests**: named versions of a bot's instructions in `defineBot`, a split of new conversations by visitor, `version` on every report and admin record, compared in the dashboard and with `askdare eval --version`. See [Prompt versions](prompt-versions.md).
- **More tools**: `httpTool` calls one endpoint of your own API behind a fixed URL template; web search as a fallback when your documents have nothing (off by default); the visitor approves a tool call in the chat before it runs; and tools from a remote MCP server with the new [`@boldare/askdare-mcp`](../packages/askdare-mcp). Remote calls have their own limits. See [Tools](tools.md) and [Web search](knowledge-base.md#web-search-as-a-fallback).
- **Attachments in your own storage**: with your own conversation store and a file store, such as `s3Files()` from the new [`@boldare/askdare-s3`](../packages/askdare-s3) (AWS S3, Cloudflare R2 or MinIO), visitors' files stay in your bucket and every turn sends them inline, so nothing is kept at OpenAI. See [Attachments](attachments.md#in-your-own-storage).
- **Model settings**: reasoning effort and verbosity next to the model ID, checked by `doctor` against the model. See [Configuration](configuration.md#model-settings).
- **The console for teams**: roles (`viewer`, `reviewer`, `developer`, `owner`) and a scope to some bots, and an owner deletes a conversation for a deletion request. See [Admin](admin.md#roles) and the [read-only demo console](https://askdare.vercel.app/demo-console).

## 0.7: support-grade

- **Handoff to a person**: a "Talk to a person" button and a `handoff` tool the model calls when it can't help, with `webhookHandoff()` (signed with Standard Webhooks) or `emailHandoff()` delivering the request. It is one-way: a person from your team answers the visitor by email. Outside your office hours, the handoff's form takes a message instead. See [Handoff](handoff.md).
- **Forms in the chat**: `defineForm` with text, email, phone, select, textarea and consent fields, validated on the server and drawn by the widget with no code on your site. Each sent form goes to your `onLead`, and its values reach the model only for the fields you mark. See [Forms](forms.md).
- **Admin console and dashboard**: a console at `/api/chat/admin`, off by default, with each bot's configuration, `doctor`, a playground and conversation reviews, signed in with `ADMIN_SECRET` or an identity token. Records live in an admin store (memory, Postgres or Upstash), and the new [`@boldare/askdare-admin`](../packages/askdare-admin) adds a dashboard: cost per bot, day and model, ratings, unanswered questions, leads and handoffs. Deleting a conversation deletes its records. See [Admin](admin.md).

- **A greeting next to the launcher and an unread badge**: `widget.launcherGreeting` invites visitors after a few seconds, and answers that arrive while the chat is closed are counted on the launcher. See [Embedding](embedding.md#a-greeting-and-an-unread-badge).
