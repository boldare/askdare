# AG-UI

Already building your chat with an AG-UI client, such as assistant-ui's AG-UI runtime or CopilotKit? `@boldare/askdare-ag-ui` puts askdare's backend behind it with one agent. You keep your components, and askdare's server keeps deciding the model, the instructions, the tools, the knowledge, the limits and the conversation itself ([ADR-0004](adr/0004-threat-model.md), [ADR-0043](adr/0043-ai-sdk-and-ag-ui-adapters.md)).

`AskdareAgent` is an `AbstractAgent` from `@ag-ui/client` that runs in the browser. It talks to your askdare chat route with askdare's own protocol and turns its events into AG-UI events: answers, citations, tool cards, reply options, handoff, forms, and approvals as interrupts. Each run sends only what a visitor sends in askdare's own chat.

See it live on [/examples/ag-ui](https://askdare.vercel.app/examples/ag-ui). Its code is in [`site/app/(site)/examples/ag-ui/`](https://github.com/boldare/askdare/tree/main/site/app/(site)/examples/ag-ui).

## Install

```bash
npm install @boldare/askdare-ag-ui @ag-ui/client rxjs@7.8.1
```

You need askdare's chat route first ([Getting started](getting-started.md)). The agent calls it on the page's own origin. Install the `rxjs` that `@ag-ui/client` pins (see [rxjs](#rxjs)).

## Set up with assistant-ui

```bash
npm install @assistant-ui/react @assistant-ui/react-ag-ui
```

Read the bot's public settings in a Server Component and pass them down, as for a chat inside a page ([React](react.md)):

```tsx
// app/help/page.tsx
import { getChatConfig } from '@boldare/askdare/next';
import { bots } from '@/askdare.config';
import { HelpChat } from './help-chat';

export default function HelpPage() {
  return <HelpChat config={getChatConfig({ bots, bot: 'support' })} />;
}
```

Create the agent once, hand it to `useAgUiRuntime`, and let assistant-ui restore the thread with `connectAgent()` when the page opens:

```tsx
// app/help/help-chat.tsx
'use client';

import { AssistantRuntimeProvider, type ThreadHistoryAdapter } from '@assistant-ui/react';
import { useAgUiRuntime } from '@assistant-ui/react-ag-ui';
import type { ChatConfig } from '@boldare/askdare/next';
import { AskdareAgent } from '@boldare/askdare-ag-ui';
import { useState } from 'react';

// No messages of its own: `unstable_resume` makes assistant-ui call connectAgent(), which loads
// the stored conversation and a card that waits.
const history: ThreadHistoryAdapter = {
  load: async () => ({ messages: [], unstable_resume: true }),
  append: async () => {},
};

export function HelpChat({ config }: { config: ChatConfig }) {
  const [agent] = useState(() => new AskdareAgent({ config }));
  const runtime = useAgUiRuntime({ agent, adapters: { history } });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* Your thread, drawn with assistant-ui's primitives. What each event holds is below. */}
    </AssistantRuntimeProvider>
  );
}
```

On a first visit there is nothing to restore, and assistant-ui keeps an empty assistant message from that run. Render nothing for an assistant message that has no content and isn't running.

While an approval card waits, assistant-ui refuses a plain send. Send the visitor's message with `useAgUiSteerAway()` then: it cancels the card and sends the message in one run, and askdare expires the card, as when a visitor writes instead of answering in its own chat.

`AskdareAgent` takes `AgentConfig` (`agentId`, `description`, `threadId`, `initialMessages`, `initialState`, `debug`, `maxEnforcedEntries`) and:

| Option | Type | Notes |
| --- | --- | --- |
| `config` | `ChatConfig` | What `getChatConfig` returns. Import its type from `@boldare/askdare/next`. |
| `storage` | `{ get, set, remove }` | Where the conversation's resume token lives. Default: the page's `localStorage`, under the keys askdare's own chat uses. The agent keeps no ratings there. |
| `humanToken` | `() => Promise<string>` | Required when the bot has a human check. See [The human check](#the-human-check). |
| `fetch` | `typeof fetch` | For tests. |

It throws a `TypeError` when `config.basePath` isn't a path on the app, and when the bot has a human check and `humanToken` is missing. It touches no browser global until it is used, so it is safe to create while rendering on the server.

## CopilotKit

Checked by hand with `@copilotkit/react-core` and `@copilotkit/core` 1.93.0: their source, and `CopilotKitCore` in Node with a local `AskdareAgent` against askdare's protocol.

- **A local agent works without CopilotKit's runtime.** Pass it to `CopilotKitProvider` through `selfManagedAgents` or `agents__unsafe_dev_only`. CopilotKit says `selfManagedAgents` is "part of CopilotKit's Enterprise Intelligence tier" and asks for a `publicLicenseKey` in production. Check CopilotKit's licence before you ship.
- **Approvals work with `useInterrupt`.** `resolve({ approved: true })` approves the card, and `resolve({ approved: false })` or `cancel()` declines it. CopilotKit first adds a tool message of its own with the answer, and askdare's result for the card follows it. CopilotKit refuses an answer past the interrupt's `expiresAt` and doesn't run, so a card older than 10 minutes waits until the page reloads. The restored card has no `expiresAt` and can be cancelled then.
- **`connectAgent()` restores the thread.** `CopilotChat` calls it when it mounts: the stored conversation comes back, with the interrupt of a card that waits.
- **Tool calls render by name** through CopilotKit's tool renderers. Use render-only ones for askdare's tools: a frontend tool with a handler under the same name would run in the browser for an approval card, whose call has no result yet. **`CUSTOM` events have no built-in rendering:** read them with `agent.subscribe({ onCustomEvent })` and keep their values in your own state.
- **Keep dynamic suggestions off.** CopilotKit runs them on a clone of the agent with a new `threadId` and its own prompt as a user message. The agent can't tell that prompt from a visitor's, so it would start a new askdare conversation with it ([One conversation](#one-conversation)). Use askdare's reply options instead.

## What arrives

Each run is one askdare turn: `RUN_STARTED`, then the answer's events, then `RUN_FINISHED` or `RUN_ERROR`.

| askdare | AG-UI events | In `agent.messages` |
| --- | --- | --- |
| `conversation.created`, `user.ack`, `message.start` | none | askdare keeps the conversation's resume token. The answer's message ID is askdare's `messageId`. |
| `reasoning` | `REASONING_START`, `REASONING_END` | No content: askdare never sends reasoning text. A span still open at the end closes before `RUN_FINISHED`. |
| `text.delta` | `TEXT_MESSAGE_START` (`role: 'assistant'`), `TEXT_MESSAGE_CONTENT`, `TEXT_MESSAGE_END` | An assistant message, untrusted Markdown. A tool call, reply options, handoff, a form, reasoning and the end close it. Text after a tool call is a message of its own, `<messageId>:text-<n>`, so clients that key text by message ID keep it after the call. |
| `citation` | `CUSTOM` `askdare.citation` | `{ messageId, index, title, url? }`. The `[n]` markers stay in the text. The text stays open. |
| `tool.status` `running` | `TOOL_CALL_START` (`toolCallId`, `toolCallName`, `parentMessageId`), `TOOL_CALL_END` | A tool call without arguments: they never leave the server. |
| `tool.status` `done`, `tool.ui` | `TOOL_CALL_RESULT`, once the step's tools are done | A tool message `<callId>:result` whose `content` is the JSON of the card's data, or `null`. A bot that checks answers ([Guardrails](guardrails.md#streaming-while-answers-are-checked)) sends cards at the answer's end, so a result can be `null` first and the card's data then, in the same message. A later `null` or a second card never replaces a card's data. |
| `tool.status` `error` | `TOOL_CALL_RESULT` | `{"status":"error"}`, never the server's details. |
| `replies`, `handoff`, `form` | `CUSTOM` `askdare.replies`, `askdare.handoff`, `askdare.form` | The values below. |
| `handoff.offer` | none | Whether a person is offered under the answer ([While nobody is available](handoff.md#while-nobody-is-available)). Not carried. |
| `tool.approval` | `TOOL_CALL_START`, `TOOL_CALL_END`, then the interrupt in `RUN_FINISHED` | See [Approvals](#approvals-as-interrupts). |
| `message.end` | `RUN_FINISHED` | `result: { reason, ai?, feedback? }`. |
| `error`, a refused request, a lost answer | `RUN_ERROR` | See [Errors](#errors). |
| a dropped connection | none | askdare resumes the answer inside the run ([ADR-0027](adr/0027-stream-resume.md)). No event repeats. |
| an event type this version doesn't know | none | Ignored. |

Every tool call gets a result before `RUN_FINISHED`, except an approval card's, so no client takes askdare's tools for client tools that wait for the app.

### `CUSTOM` events

Their values are askdare's protocol events without `type` ([Protocol](protocol.md)), but `askdare.handoff`, which keeps `messageId` and `state` only. assistant-ui turns each into a `data` part named by the event's name.

- `askdare.citation`: `{ messageId, index, title, url? }`. Show the sources under the answer: a link for `url`, the title alone without one.
- `askdare.replies`: `{ messageId, items }`, one to four options. Show them under the latest answer only. A click sends the item as a new user message.
- `askdare.handoff`: `{ messageId, state }`, one of `requested`, `sent`, `saved`, `unavailable`, `failed` and `limited`. Show a text for each, such as `config.widget.texts['handoff.sent']`. The site's words while nobody is available (`handoff.unavailable`'s `message` and `link`), and whether a person is offered, don't reach the app: this value and the history's `metadata.askdare.handoff`, `{ state }`, stay as they were.
- `askdare.form`: `{ messageId, callId, name, handle, purpose }`. The fields are in `config.forms`, by `name`. Send them with `submitForm(handle, values)`.

### `RUN_FINISHED.result`

`{ reason, ai?, feedback? }`: why the answer ended (`completed`, `max_output_tokens`, `max_steps`, `content_filter`, `timeout` or `aborted`); `ai: true` when the model wrote it, a redacted answer included, and absent for a bot with `transparency.marking: false`; and `{ handle, key }` when the visitor may rate it. Pass `handle` to `rate`. `key` stays the same after a reload. The agent keeps no record of ratings: to show one again after a reload, keep it in your app by `key`.

### Errors

A failed run ends with `RUN_ERROR`:

```ts
{
  type: 'RUN_ERROR',
  message: 'Too many messages. Please wait a moment.', // in the visitor's language when askdare has a text for it
  code: 'rate_limited', // one of askdare's error codes
  metadata: { askdare: { key: 'error.rate_limited', retryAfterMs: 30000 } },
}
```

`metadata.askdare` holds `key`, `params` and `retryAfterMs` when the error has them. A run fails before any request with `invalid_input` for what askdare can't send (below), and with the widget's own texts for a file it refuses (`attachment.unsupported`, `attachment.tooLarge`, `attachment.tooMany`). A file the server refuses fails the run with the upload's own error, before the message goes out. `abortRun()` during an upload ends the run with no error and no message sent.

## Approvals as interrupts

A tool call that waits for the visitor's approval ([Tools](tools.md), [ADR-0038](adr/0038-tools.md)) ends the run with an interrupt:

```ts
outcome: {
  type: 'interrupt',
  interrupts: [{
    id: '<the card handle>',
    reason: 'tool_call',
    toolCallId: '<the call>',
    message: 'Book a 30-minute call on Tuesday at 10:00 for ana@example.com', // plain text
    responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
    expiresAt: '<ISO time, 10 minutes after the card arrived>',
  }],
}
```

Answer it in the next run:

- `resume: [{ interruptId, status: 'resolved', payload: { approved: true } }]` approves the call. The server runs it, and its `TOOL_CALL_RESULT` follows.
- `payload: { approved: false }`, or `status: 'cancelled'`, declines it. The card's call gets `{"status":"declined"}` right after `RUN_STARTED`.
- `status: 'cancelled'` with a new user message last sends that message instead. askdare expires the card, and its call gets `{"status":"expired"}`. assistant-ui's `useAgUiSteerAway()` does this.

Anything else in `resume` (no answer, several, an `approved` that isn't a boolean) fails with `invalid_input`. The answer that follows the card is a new assistant message.

The card's handle is good for 10 minutes. AG-UI refuses a `resolved` answer past `expiresAt` before the run starts, and a cancel always gets past it. An answer the server refuses because the card expired fails with `RUN_ERROR` `not_found` when it approved. When it declined, the run ends with `RUN_FINISHED` and the card's result becomes `{"status":"expired"}`. A card restored after a reload has no `expiresAt`, since the history doesn't say when its handle was issued.

## Attachments

`image` and `document` parts of the visitor's message are files: images and PDFs, within the kinds, sizes and count `config.attachments` allows. A part's source must be inline data (`{ type: 'data', value, mimeType }`) or a `data:` or `blob:` URL. With a Content Security Policy, `blob:` URLs need `blob:` in `connect-src`. Inline data and `data:` URLs need nothing. A provider's file ID (`{ type: 'file' }`), any other URL, `audio` and `video` are refused with `attachment.unsupported` before any upload. The files go through askdare's `POST /attachments` before the message, as in askdare's own chat, which downsizes images and drops their EXIF data. A document's `metadata.filename`, when you set it, names the upload. After a reload, a user message has only the count, in `metadata.askdare.attachments`.

## Restoring with `connectAgent()`

`connectAgent()` emits `RUN_STARTED`, a `MESSAGES_SNAPSHOT` of the latest page of the stored conversation, and `RUN_FINISHED`, with the interrupt when the latest answer's card waits. Without a stored conversation, or for one that is gone, the snapshot is empty.

Each stored message is a message of its own, with the ID its live run gave it. One case differs: live, the text after a tool call is a message of its own, `<messageId>:text-<n>`, and the snapshot merges it into the answer, `<messageId>`. The messages:

- A user message: `{ id, role: 'user', content }`, with `metadata.askdare.attachments` when files went with it.
- An answer: `{ id, role: 'assistant', content, toolCalls }`, with a tool call (`arguments: '{}'`) for each card and for an approval card. `metadata.askdare` holds what AG-UI's message has no place for: `citations`, `replies`, `handoff`, `forms`, `approval`, `feedback` and `ai`, when there are any. Your markup carries the mark on: put `ai-disclosure="ai-autonomous"` on the element of an answer whose `ai` is `true` ([Compliance](compliance.md#marking-of-generated-content)).
- A message that someone from your team wrote in a live chat: an answer with `metadata.askdare.author` `'person'`, and `name` when the bot shows names. Show who wrote it, so it doesn't read as the bot's. The name is plain text.
- A tool message `<callId>:result` for each settled call: the card's data, or for an approval card the run's data or `null` when approved, `{"status":"declined"}` or `{"status":"expired"}`. A card that waits has none.

The history keeps no reasoning and no tool without a card. assistant-ui puts `metadata.askdare` in `metadata.custom.askdare`.

### Bots with live chat

The agent doesn't carry [live chat](handoff.md#live-chat). It doesn't read a person's replies or send them the visitor's messages. When a bot with `handoff.live` hands off, the handoff's state is `waiting`, and the visitor's messages fail with `live_chat` (`409`) as a `RUN_ERROR` until the chat ends or is missed; the bot doesn't answer meanwhile. The person's replies appear with the next `loadHistory`, marked as theirs.

So give a page with your own chat a bot without `live`: its handoffs go to `onHandoff`, or one-way through the live channel. The same handler can serve both bots. If you need live chat, use askdare's own chat.

## Methods

The agent also does what askdare's own chat does beside sending:

| Method | What it does |
| --- | --- |
| `loadHistory({ before?, signal? })` | A page of the stored conversation as `{ messages, before? }`, with the messages `connectAgent()` restores. Pass `before` for the next older page. Rejects with an `Error` whose message is the text to show, or with an `AbortError` when `identify` or `deleteConversation` ended the conversation it was loading. |
| `rate(handle, rating, comment?)` | Rates an answer with `'up'`, `'down'` or `null`. Resolves to the error text to show, or `undefined`. Nothing is kept in storage. |
| `submitForm(handle, values)` | Sends a form's values: text by field name, `true` or `false` for a consent. Resolves to `{ state: 'sent', handoff? }`, `{ state: 'open', errors?, error? }` (`errors` holds a text key per field, for `config.widget.texts`) or `{ state: 'expired' }`. |
| `handoff()` | Asks for a person, as the chat's "Talk to a person" button does. Resolves to `{ state, form? }` or `{ error }`. Show it in your own state. |
| `identify(token)` | Signs the visitor in with a token from your backend, or out with `null` ([Identity](identity.md)). Resolves to `true` when the stored conversation is gone from this browser, or when the session request failed, so nobody knows yet whose it is: clear the messages then, and load the history again. A run or a `loadHistory` still under way belonged to it, so it has ended, a run with no further event. |
| `setLocale(tag)` | Switches the language of answers and errors. Resolves to `{ widget, forms? }` in it, or `undefined` when they can't be loaded or a later switch overtook this one. |
| `deleteConversation()` | Deletes the conversation on the server and forgets it in this browser. A run or a `loadHistory` still under way ends first. Clear the messages after it. |

`abortRun()` stops the agent's runs: their requests and uploads are aborted, and the run ends with no further event. Unsubscribing from `run()` does the same. assistant-ui's Cancel calls it. `clone()` gives a copy on the same conversation, as AG-UI middleware and CopilotKit use it.

## What's ignored from `RunAgentInput`, and why

askdare's server keeps the conversation and decides the instructions and the tools ([ADR-0004](adr/0004-threat-model.md)), so only the newest user message, its files, or the answer in `resume` leave the browser:

- **`tools`:** the client's own tools are never sent, and askdare never asks the app to run one. In development, the agent warns once when `tools` isn't empty. AG-UI clients send their registered tools with every run, so the run goes on.
- **`context`:** never sent. The client never chooses what the model reads.
- **`state`:** never sent. askdare emits no `STATE_*` events.
- **`forwardedProps`:** never sent.
- **Earlier messages and system messages:** never sent. The server has the conversation.
- **`threadId` and `runId`:** stay in the browser. They name the run's events only.

## What isn't available, and why

askdare's server keeps one linear conversation per visitor and runs every tool itself, so some of AG-UI doesn't apply:

- **Regenerating an answer:** a run whose newest user message the agent already sent, or read from the history, fails with `invalid_input`. assistant-ui's reload does this.
- **Editing a sent message:** assistant-ui sends an edit as a new user message, which the agent can't tell from a new one. Render no edit action. The example renders none.
- **Client tools:** never called. Every tool call is the server's, with its result.
- **AG-UI state and `STATE_*` events:** not available.
- **Several threads:** one conversation per bot per browser (below).

## What your app must provide

askdare's own chat guarantees these. With your own components, they are your app's job:

### The AI notice

Show `config.widget.texts['disclosure.text']` before the first message, with a link to `config.widget.disclosure.privacyUrl` when it is set, unless the bot sets `disclosure: false` ([Compliance](compliance.md), [ADR-0019](adr/0019-compliance-and-guardrails.md)).

### Safe rendering

Answers are untrusted Markdown ([Threat model](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md), T4): no raw HTML, links only after a check for `http:`, `https:` and `mailto:`, and no remote images unless you allow their hosts. The example renders answers with Streamdown's `core` entry, which escapes HTML, with the settings of [AI SDK UI](ai-sdk.md#safe-rendering): `linkSafety={{ enabled: false }}`, a `urlTransform` that keeps only http(s) and mailto links, and `disallowedElements={['img']}`.

Render reply options, form texts, handoff states, approval summaries, citation titles and tool data as plain text, never as Markdown or HTML.

### Accessibility

Label the message field, keep focus visible, and announce finished answers and statuses in a polite live region (`role="status"`), not the stream as it arrives. [Accessibility](accessibility.md) covers askdare's own chat, not yours.

### The human check

When `config.humanCheck` is set, the bot wants a Cloudflare Turnstile token before a new session ([ADR-0023](adr/0023-human-check-and-react-budget.md)). Render the challenge with `config.humanCheck.siteKey` and pass `humanToken`, which the agent calls when it needs a token, as [AI SDK UI](ai-sdk.md#the-human-check) shows. The example pages share `human-check.tsx`.

### Tool cards

Pick a component by the tool call's name (`get_current_time`), with assistant-ui's or CopilotKit's tool renderers, and read the card's data from the call's result. askdare's `toolRenderers` belong to its own React entry and don't apply here. [ADR-0017](adr/0017-tool-renderers.md)'s rules stay: show the data as text, put links through the URL check above, and make a click a visitor message.

## Same origin only

The agent calls the chat route on the page's own origin, as `Root` does ([ADR-0011](adr/0011-react-api-and-inline-chat.md)). The server refuses cross-site requests, and askdare adds no CORS. It keeps the resume token in the page's `localStorage` under askdare's keys, with the access token in memory, and sets no cookie ([Privacy](privacy.md)).

## One conversation

There is one conversation per bot per browser, shared with askdare's own chat (the widget or `@boldare/askdare/react`) and the AI SDK transport on the same origin, so a visitor who switches between them keeps it.

The conversation belongs to the first `threadId` the agent runs or connects with, so a page load with a fresh random `threadId` keeps the stored conversation. A run or `connectAgent()` with another `threadId` starts a new conversation, as "New chat" does in the widget. Going back to an earlier `threadId` starts another one: askdare doesn't keep several threads.

Don't render the agent with `@boldare/askdare/react` or the AI SDK transport on one page. Each bundles askdare's browser client, so the page would load it twice and run two chats on one conversation.

## Supported versions

`@ag-ui/client` 1.0.5 or later within 1, `rxjs` 7.8.1 or later within 7, and the same minor of `@boldare/askdare` as this package. assistant-ui and CopilotKit are your app's. CI tests the lowest (`@ag-ui/client` 1.0.5 with `rxjs` 7.8.1) and the newest `@ag-ui/client`, and the nightly canary the newest every day ([Support](support.md)).

### rxjs

`@ag-ui/client` 1.0.5 pins `rxjs` 7.8.1. A fresh `npm install @boldare/askdare-ag-ui @ag-ui/client` resolves the agent's `rxjs` peer to the newest 7.x beside it, so the app gets two copies. Checked with npm and the packed add-on: a run works with two copies, and `useAgUiRuntime({ agent })` type-checks, since the agent's types name no `rxjs` type. Install the `rxjs` that `@ag-ui/client` pins (`npm install rxjs@7.8.1`) to keep one copy, and do so if your own code types the agent's `Observable` with your `rxjs`.
