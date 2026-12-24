# @boldare/askdare-ai-sdk

[`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare)'s backend behind the Vercel AI SDK's `useChat`: one transport for a chat built with the AI SDK, AI Elements or assistant-ui's AI SDK runtime.

**[askdare website and docs](https://askdare.vercel.app)** · [AI SDK UI guide](https://askdare.vercel.app/docs/ai-sdk) · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-ai-sdk)

You keep your components. askdare's server keeps deciding the model, the instructions, the tools, the knowledge, the limits and the conversation itself ([ADR-0043](https://github.com/boldare/askdare/blob/main/docs/adr/0043-ai-sdk-and-ag-ui-adapters.md)). The transport runs in the browser, talks to your askdare chat route on the same origin, and turns askdare's events into the AI SDK's message parts.

## Install

```bash
npm install @boldare/askdare-ai-sdk ai @ai-sdk/react
```

## Use

```tsx
// app/help/page.tsx, a Server Component
import { getChatConfig } from '@boldare/askdare/next';
import { bots } from '@/askdare.config';
import { HelpChat } from './help-chat';

export default function HelpPage() {
  return <HelpChat config={getChatConfig({ bots, bot: 'support' })} />;
}
```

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
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    });

  useEffect(() => {
    transport.loadHistory().then((page) => setMessages(page.messages), () => {});
  }, [transport, setMessages]);

  // Render `messages` with your components.
}
```

## What you get

- **Only the newest message leaves the browser:** its text and files, or the answer to an approval card. Earlier messages, system messages, `body`, `headers` and `metadata` stay in the browser.
- **askdare's features as message parts:** `text`, an empty `reasoning` part while the model thinks, sources as `source-url` and `source-document`, tool cards as `tool-<name>` parts with the card's data as `output`, and `data-askdare-replies`, `data-askdare-handoff` and `data-askdare-form`. `metadata.askdare` holds the rating handle, and the end reason of an answer streamed in the page.
- **Approvals as the AI SDK's own:** a card is a tool part in `approval-requested`. Answer it with `addToolApprovalResponse`.
- **Errors as `AskdareError`:** `useChat`'s `error`, with `code`, the message in the visitor's language when askdare has a text for it, and `key`, `params` and `retryAfterMs` when the error has them.
- **Resume inside the stream:** a dropped connection picks the answer up where it stopped while the server still has it, so `reconnectToStream` answers `null`.
- **No live chat:** when a bot with `handoff.live` hands off, the visitor's messages fail with `live_chat` (`409`) until that chat ends. Use a bot without `live` here ([Bots with live chat](https://askdare.vercel.app/docs/ai-sdk#bots-with-live-chat)). What a person wrote in one comes back from `loadHistory` with `metadata.askdare.author: 'person'`, and their `name` when the bot shows names.
- **Methods:** `loadHistory({ before })`, `rate`, `submitForm`, `handoff`, `identify`, `setLocale` and `deleteConversation`. The transport keeps no ratings: to show one again after a reload, keep it by its `feedback.key`.

Regenerating an answer, editing a sent message, client tools and several conversations aren't available: askdare's server keeps one linear conversation and runs every tool itself.

## What your app must provide

askdare's own chat guarantees these, and your components must too:

- **The AI notice:** `config.widget.texts['disclosure.text']` before the first message, unless the bot turns it off.
- **Safe rendering:** answers are untrusted Markdown. Render them with Streamdown's `core` entry, links checked for http(s) and mailto, and no images. Reply options, forms, handoff states, approval summaries and tool data are plain text.
- **Accessibility:** a labelled field, visible focus and a polite live region for finished answers.
- **The human check:** for a bot with one, render Turnstile and pass `humanToken`.
- **Tool cards** chosen by tool name, with their data shown as text.

The [AI SDK UI guide](https://askdare.vercel.app/docs/ai-sdk) has the mapping table, the Streamdown settings and a Turnstile example, and [/examples/ai-sdk](https://askdare.vercel.app/examples/ai-sdk) runs all of it.

## Same origin only

The transport calls the chat route on the page's own origin, as askdare's React entry does. It keeps the conversation's resume token in the page's `localStorage` under askdare's keys, so the conversation is shared with askdare's own chat on the same origin. Don't render both on one page: each would load askdare's browser client.

## Requirements

`ai` 7.1 or later within 7, `@boldare/askdare` of the same minor, React for `useChat`, and an askdare chat route on the same origin.

## License

MIT
