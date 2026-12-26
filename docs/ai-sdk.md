# AI SDK UI

Already building your chat with the Vercel AI SDK (`useChat`, AI Elements or assistant-ui's AI SDK runtime)? `@boldare/askdare-ai-sdk` puts askdare's backend behind it with one transport. You keep your components, and askdare's server keeps deciding the model, the instructions, the tools, the knowledge, the limits and the conversation itself ([ADR-0004](adr/0004-threat-model.md), [ADR-0043](adr/0043-ai-sdk-and-ag-ui-adapters.md)).

The transport runs in the browser. It talks to your askdare chat route with askdare's own protocol and turns its events into the AI SDK's message parts: answers, sources, tool cards, reply options, handoff, forms and approvals. Each request sends only what a visitor sends in askdare's own chat.

See it live on [/examples/ai-sdk](https://askdare.vercel.app/examples/ai-sdk). Its code is in [`site/app/(site)/examples/ai-sdk/`](https://github.com/boldare/askdare/tree/main/site/app/(site)/examples/ai-sdk), with components in AI Elements' shape in [`site/components/ai-elements/`](https://github.com/boldare/askdare/tree/main/site/components/ai-elements).

## Install

```bash
npm install @boldare/askdare-ai-sdk ai @ai-sdk/react
```

You need askdare's chat route first ([Getting started](getting-started.md)). The transport calls it on the page's own origin.

## Set up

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

Create the transport once, hand it to `useChat`, and load the stored conversation when the page opens:

```tsx
// app/help/help-chat.tsx
'use client';

import { useChat } from '@ai-sdk/react';
import type { ChatConfig } from '@boldare/askdare/next';
import { type AskdareUIMessage, askdareTransport } from '@boldare/askdare-ai-sdk';
import { lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { useEffect, useState } from 'react';

export function HelpChat({ config }: { config: ChatConfig }) {
  const [transport] = useState(() => askdareTransport({ config }));
  const { messages, setMessages, sendMessage, addToolApprovalResponse, status, error } =
    useChat<AskdareUIMessage>({
      transport,
      // An approval card's answer goes out as soon as the visitor clicks.
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    });

  useEffect(() => {
    transport.loadHistory().then((page) => setMessages(page.messages), () => {});
  }, [transport, setMessages]);

  // Render `messages` with your components. What each part holds is below.
}
```

`askdareTransport` takes:

| Option | Type | Notes |
| --- | --- | --- |
| `config` | `ChatConfig` | What `getChatConfig` returns. Import its type from `@boldare/askdare/next`. |
| `storage` | `{ get, set, remove }` | Where the conversation's resume token lives. Default: the page's `localStorage`, under the keys askdare's own chat uses. The transport keeps no ratings there. |
| `humanToken` | `() => Promise<string>` | Required when the bot has a human check. See [The human check](#the-human-check). |
| `fetch` | `typeof fetch` | For tests. |

It throws a `TypeError` when `config.basePath` isn't a path on the app, and when the bot has a human check and `humanToken` is missing. It touches no browser global until it is used, so it is safe to create while rendering on the server.

## What arrives

Each askdare event becomes UI message chunks, so `useChat` builds the parts you render.

| askdare | Chunks | In the message |
| --- | --- | --- |
| `conversation.created`, `user.ack` | none | askdare keeps the conversation's resume token. `useChat` keeps its own message IDs. |
| `message.start` | `start` with the answer's `messageId`, `start-step` | A new assistant message. The answer to an approval card has `start` without `messageId` and no `start-step`, so the card's message goes on. |
| `reasoning` | `reasoning-start`, `reasoning-end` | An empty `reasoning` part while the model thinks. askdare never sends reasoning text. |
| `text.delta` | `text-start`, `text-delta`, `text-end` | `text` parts, untrusted Markdown. A reasoning, tool or data part ends a text part, and the text after it is a new one. A source doesn't. |
| `citation` | `source-url` or `source-document` | A link (`sourceId` is the `[n]` in the text, `url`, `title`), or a document without a link (`title`, `mediaType: 'application/octet-stream'`). The `[n]` markers stay in the text. |
| `tool.status` `running` | `tool-input-available` | A `tool-<name>` part. `input` is always `{}`: arguments never leave the server. `providerExecuted` is true. |
| `tool.status` `done`, `tool.ui` | `tool-output-available`, once the step's tools are done | `output` is the card's data from the tool's `ui`, or `null` for a tool without a card. A bot that checks answers before they show ([Guardrails](guardrails.md#streaming-while-answers-are-checked)) sends cards with the checked answer at its end, so a part can show `output: null` first and get the card's data then. An answer the checks replace comes without its cards. |
| `tool.status` `error` | `tool-output-error` | A generic `errorText`, never the server's details. |
| `replies` | `data-askdare-replies` | Reply options, `{ items }`. |
| `handoff` | `data-askdare-handoff` | `{ state }`. A later state replaces `requested` in the same part. |
| `handoff.offer` | none | Whether a person is offered under the answer ([While nobody is available](handoff.md#while-nobody-is-available)). Not carried. |
| `form` | `data-askdare-form` | `{ callId, name, handle, purpose, state: 'open' }`. |
| `tool.approval` | `tool-input-available`, `tool-approval-request` | A `tool-<name>` part in `approval-requested`, with the card's handle as `approval.id` and its summary as `approval.requestReason`. When the visitor's answer is refused or lost before anything starts, the part goes back to `approval-requested`, so they can answer again, or to `output-error` once the card has expired. |
| `message.end` | `finish-step`, `finish` | `finishReason`: `stop` for `completed`, `length` for `max_output_tokens`, `content-filter` for `content_filter`, `other` for the rest. `metadata.askdare` gets `reason`, `ai` when the model wrote the answer, and `feedback` when it may be rated. |
| `error`, a refused request, a lost answer | the stream fails | `useChat`'s `error` is an `AskdareError`. |
| a dropped connection | none | askdare resumes the answer inside the same stream ([ADR-0027](adr/0027-stream-resume.md)). |
| an event type this version doesn't know | none | Ignored. |

### Data parts and metadata

`AskdareUIMessage` is a `UIMessage` typed with askdare's parts. Pass your own tool types to type your `tool-<name>` parts: `AskdareUIMessage<MyTools>`.

- `data-askdare-replies`: `{ items: string[] }`, one to four options. Show them under the latest answer only. A click is `sendMessage({ text: item })`.
- `data-askdare-handoff`: `{ state }`, one of `requested`, `sent`, `saved`, `unavailable`, `failed` and `limited`. Show a text for each, such as `config.widget.texts['handoff.sent']`. The site's words while nobody is available (`handoff.unavailable`'s `message` and `link`), and whether a person is offered, don't reach the app.
- `data-askdare-form`: `{ callId, name, handle?, purpose, state }`. The fields are in `config.forms`, by `name`. `handle` is there while the form is `open`.
- `metadata.askdare.reason`: why an answer streamed in this page ended. The history doesn't keep it.
- `metadata.askdare.feedback`: `{ handle, key }` on answers the visitor may rate. Pass `handle` to `rate`. `key` stays the same after a reload. The transport keeps no record of ratings: to show one again after a reload, keep it in your app by `key`.
- `metadata.askdare.ai`: `true` on answers the model wrote, redacted ones included, after a reload too; absent for a bot with `transparency.marking: false`. Your markup carries the mark on: put `ai-disclosure="ai-autonomous"` on the answer's element when it is `true` ([Compliance](compliance.md#marking-of-generated-content)).
- `metadata.askdare.attachments`: after a reload, how many files went with a visitor's message. Their content never comes back.
- `metadata.askdare.author`: `'person'`, after a reload, on an `assistant` message that someone from your team wrote in a live chat, with `metadata.askdare.name` when the bot shows names. Show who wrote it, so it doesn't read as the bot's. The name is plain text.

### Errors

A failed answer fails the stream with an `AskdareError`, which is `useChat`'s `error`:

```ts
import { AskdareError } from '@boldare/askdare-ai-sdk';

if (error instanceof AskdareError && error.code === 'rate_limited') {
  // error.message is in the visitor's language when askdare has a text for it.
  // error.retryAfterMs says how long to wait.
}
```

It has `code` (one of askdare's error codes), `message`, and `key`, `params` and `retryAfterMs` when the error has them. `sendMessages` rejects with one too, before any request: `invalid_input` for what askdare can't send (below), and the widget's own texts for a file it refuses (`attachment.unsupported`, `attachment.tooLarge`, `attachment.tooMany`). A file the server refuses rejects with the upload's own error, before the message goes out. `stop()` during an upload ends as an abort, with no error and no message sent.

### Attachments

`file` parts of the visitor's message are read (a `data:` or `blob:` URL; with a Content Security Policy, `blob:` URLs need `blob:` in `connect-src`, `data:` URLs need nothing), checked against the kinds and sizes `config.attachments` allows, uploaded through askdare's `POST /attachments`, and sent with the message. Images are downsized and their EXIF data dropped first, as in askdare's own chat. Use `convertFileListToFileUIParts` from `ai`, or `sendMessage({ text, files })`.

### Bots with live chat

The transport doesn't carry [live chat](handoff.md#live-chat). It doesn't read a person's replies or send them the visitor's messages. When a bot with `handoff.live` hands off, the handoff's state is `waiting`, and the visitor's messages fail with `live_chat` (`409`) as `useChat`'s `error` until the chat ends or is missed; the bot doesn't answer meanwhile. The person's replies appear with the next `loadHistory`, marked as theirs.

So give a page with your own chat a bot without `live`: its handoffs go to `onHandoff`, or one-way through the live channel. The same handler can serve both bots. If you need live chat, use askdare's own chat.

## Methods

The transport also does what askdare's own chat does beside sending:

| Method | What it does |
| --- | --- |
| `loadHistory({ before?, signal? })` | The stored conversation as `{ messages, before? }`, with the parts the live stream builds, but no reasoning and no tool without a card, which the history doesn't keep. An approval card's answer is in the card's message, as it streamed. Pass `before` for the next older page. Rejects with `AskdareError`. |
| `rate(handle, rating, comment?)` | Rates an answer with `'up'`, `'down'` or `null`. Resolves to the error text to show, or `undefined`. Nothing is kept in storage. |
| `submitForm(handle, values)` | Sends a form's values: text by field name, `true` or `false` for a consent. Resolves to `{ state: 'sent', handoff? }`, `{ state: 'open', errors?, error? }` (`errors` holds a text key per field, for `config.widget.texts`) or `{ state: 'expired' }`. |
| `handoff()` | Asks for a person, as the chat's "Talk to a person" button does. Resolves to `{ state, form? }` or `{ error }`. Show it in your own state. |
| `identify(token)` | Signs the visitor in with a token from your backend, or out with `null` ([Identity](identity.md)). Resolves to `true` when the stored conversation is gone from this browser, or when the session request failed, so nobody knows yet whose it is: clear the messages then, and load the history again. An answer or a `loadHistory` still under way belonged to it, so it has ended as an abort (`AbortError`), which `useChat` ends quietly. |
| `setLocale(tag)` | Switches the language of answers and errors. Resolves to `{ widget, forms? }` in it, or `undefined` when they can't be loaded or a later switch overtook this one. |
| `deleteConversation()` | Deletes the conversation on the server and forgets it in this browser. An answer or a `loadHistory` still under way ends as an abort first. Clear the messages after it. |

## What isn't available, and why

askdare's server keeps one linear conversation per visitor and runs every tool itself, so some of the AI SDK doesn't apply:

- **Regenerating an answer** (`regenerate`, `trigger: 'regenerate-message'`) and **editing a sent message** (`sendMessage` with a `messageId`): `sendMessages` rejects with `invalid_input`.
- **Client tools** (`onToolCall`, `addToolOutput`): never called. Every `tool-<name>` part is the server's, marked `providerExecuted`.
- **Earlier messages, system messages, `body`, `headers` and `metadata`:** never sent. The server has the conversation, and the client never chooses the instructions.
- **Several conversations:** one per bot per browser, shared with askdare's own chat. `chatId` is ignored. After `deleteConversation`, the next message starts a new one.
- **`resume` and `reconnectToStream`:** not needed. A dropped answer resumes inside the same stream, so `reconnectToStream` always answers `null`.

## What your app must provide

askdare's own chat guarantees these. With your own components, they are your app's job:

### The AI notice

Show `config.widget.texts['disclosure.text']` before the first message, with a link to `config.widget.disclosure.privacyUrl` when it is set, unless the bot sets `disclosure: false` ([Compliance](compliance.md), [ADR-0019](adr/0019-compliance-and-guardrails.md)).

### Safe rendering

Answers are untrusted Markdown ([Threat model](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md), T4): no raw HTML, links only after a check for `http:`, `https:` and `mailto:`, and no remote images unless you allow their hosts. AI Elements renders answers with Streamdown. Use its `core` entry, which escapes HTML (the default `streamdown` entry renders it), and these settings:

```tsx
import { Streamdown } from 'streamdown/core';

const SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const safeUrl = (url: string): string | null => {
  try {
    return SCHEMES.has(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
};

<Streamdown linkSafety={{ enabled: false }} urlTransform={safeUrl} disallowedElements={['img']}>
  {part.text}
</Streamdown>;
```

`linkSafety` off keeps links as `<a>` elements, which screen readers and keyboards expect. Turn it on if you want a confirmation before a visitor leaves.

Render reply options, form texts, handoff states, approval summaries and tool data as plain text, never as Markdown or HTML.

### Accessibility

Label the message field, keep focus visible, and announce finished answers and statuses in a polite live region (`role="status"`), not the stream as it arrives. [Accessibility](accessibility.md) covers askdare's own chat, not yours.

### The human check

When `config.humanCheck` is set, the bot wants a Cloudflare Turnstile token before a new session ([ADR-0023](adr/0023-human-check-and-react-budget.md)). Render the challenge with `config.humanCheck.siteKey` and pass `humanToken`, which the transport calls when it needs a token:

```ts
const transport = askdareTransport({
  config,
  humanToken: () =>
    new Promise((resolve, reject) => {
      // Load https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit, then:
      window.turnstile.render(container, {
        sitekey: config.humanCheck.siteKey,
        action: config.botId.slice(0, 32),
        callback: resolve,
        'error-callback': reject,
      });
    }),
});
```

Load Turnstile's script only for a bot that has a check. The example page's `human-check.tsx` shows a complete version.

### Tool cards

Pick a component by the part's tool name (`tool-get_current_time`), as the AI SDK does for generative UI. askdare's `toolRenderers` belong to its own React entry and don't apply here. [ADR-0017](adr/0017-tool-renderers.md)'s rules stay: show `output` as text, put links through the URL check above, and make a click a visitor message with `sendMessage`.

## Same origin only

The transport calls the chat route on the page's own origin, as `Root` does ([ADR-0011](adr/0011-react-api-and-inline-chat.md)). The server refuses cross-site requests, and askdare adds no CORS. It keeps the resume token in the page's `localStorage` under askdare's keys, with the access token in memory, and sets no cookie ([Privacy](privacy.md)).

## One conversation with askdare's chat

On the same origin, the transport, askdare's own chat (the widget or `@boldare/askdare/react`) and the AG-UI agent of `@boldare/askdare-ag-ui` ([AG-UI](ag-ui.md)) keep the conversation under the same storage key, so a visitor who switches between them keeps the conversation.

Don't render the transport with `@boldare/askdare/react` or the AG-UI agent on one page. Each bundles askdare's browser client, so the page would load it twice and run two chats on one conversation.

## Supported versions

`ai` 7.1 or later within 7, and the same minor of `@boldare/askdare` as this package. `@ai-sdk/react` is your app's: any version that pins an `ai` in that range. CI tests the lowest (`ai` 7.1.0) and the newest, and the nightly canary the newest every day ([Support](support.md)).
