# @boldare/askdare-ag-ui

[`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare)'s backend behind AG-UI clients: one agent for a chat built with assistant-ui's AG-UI runtime or CopilotKit.

**[askdare website and docs](https://askdare.vercel.app)** · [AG-UI guide](https://askdare.vercel.app/docs/ag-ui) · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-ag-ui)

You keep your components. askdare's server keeps deciding the model, the instructions, the tools, the knowledge, the limits and the conversation itself ([ADR-0043](https://github.com/boldare/askdare/blob/main/docs/adr/0043-ai-sdk-and-ag-ui-adapters.md)). `AskdareAgent` is an `AbstractAgent` from `@ag-ui/client` that runs in the browser, talks to your askdare chat route on the same origin, and turns askdare's events into AG-UI events.

## Install

```bash
npm install @boldare/askdare-ag-ui @ag-ui/client rxjs@7.8.1
```

Install the `rxjs` that `@ag-ui/client` pins, so the app has one copy.

## Use with assistant-ui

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

import { AssistantRuntimeProvider, type ThreadHistoryAdapter } from '@assistant-ui/react';
import { useAgUiRuntime } from '@assistant-ui/react-ag-ui';
import type { ChatConfig } from '@boldare/askdare/next';
import { AskdareAgent } from '@boldare/askdare-ag-ui';
import { useState } from 'react';

// `unstable_resume` makes assistant-ui call connectAgent(), which restores the conversation.
const history: ThreadHistoryAdapter = {
  load: async () => ({ messages: [], unstable_resume: true }),
  append: async () => {},
};

export function HelpChat({ config }: { config: ChatConfig }) {
  const [agent] = useState(() => new AskdareAgent({ config }));
  const runtime = useAgUiRuntime({ agent, adapters: { history } });
  return <AssistantRuntimeProvider runtime={runtime}>{/* your thread */}</AssistantRuntimeProvider>;
}
```

## What you get

- **Only the newest user message leaves the browser:** its text and files, or the answer to an approval interrupt. `tools`, `context`, `state`, `forwardedProps`, earlier messages and `threadId` stay in the browser.
- **askdare's features as AG-UI events:** `TEXT_MESSAGE_*`, `REASONING_START` and `REASONING_END` without content, tool calls without arguments with their `TOOL_CALL_RESULT` (the card's data or `null`), and `CUSTOM` `askdare.citation`, `askdare.replies`, `askdare.handoff` and `askdare.form`. `RUN_FINISHED.result` holds the end reason and the rating handle.
- **Approvals as interrupts:** a card ends the run with an interrupt, `reason: 'tool_call'`. Answer it with `resume: [{ interruptId, status: 'resolved', payload: { approved } }]`, or `cancelled` to decline.
- **Errors as `RUN_ERROR`:** the message in the visitor's language when askdare has a text for it, the `code`, and `key`, `params` and `retryAfterMs` in `metadata.askdare`.
- **`connectAgent()` restores the thread** after a reload, with the interrupt of a card that waits.
- **Resume inside the run:** a dropped connection picks the answer up where it stopped while the server still has it.
- **No live chat:** when a bot with `handoff.live` hands off, the visitor's messages fail with `live_chat` (`409`) until that chat ends. Use a bot without `live` here ([Bots with live chat](https://askdare.vercel.app/docs/ag-ui#bots-with-live-chat)). What a person wrote in one comes back from `loadHistory` with `metadata.askdare.author: 'person'`, and their `name` when the bot shows names.
- **Methods:** `loadHistory({ before })`, `rate`, `submitForm`, `handoff`, `identify`, `setLocale` and `deleteConversation`. The agent keeps no ratings: to show one again after a reload, keep it by its `feedback.key`.

Regenerating an answer, editing a sent message, client tools, AG-UI state and several threads aren't available: askdare's server keeps one linear conversation and runs every tool itself. The first `threadId` keeps the stored conversation, and another `threadId` starts a new one.

CopilotKit works with a local agent through `selfManagedAgents` (CopilotKit's licence applies) or `agents__unsafe_dev_only`, with `useInterrupt` for approvals. Keep its dynamic suggestions off.

## What your app must provide

askdare's own chat guarantees these, and your components must too:

- **The AI notice:** `config.widget.texts['disclosure.text']` before the first message, unless the bot turns it off.
- **Safe rendering:** answers are untrusted Markdown. Render them with Streamdown's `core` entry, links checked for http(s) and mailto, and no images. Reply options, forms, handoff states, approval summaries and tool data are plain text.
- **Accessibility:** a labelled field, visible focus and a polite live region for finished answers.
- **The human check:** for a bot with one, render Turnstile and pass `humanToken`.
- **Tool cards** chosen by tool name, with their data shown as text.

The [AG-UI guide](https://askdare.vercel.app/docs/ag-ui) has the mapping table, CopilotKit, and what each event holds, and [/examples/ag-ui](https://askdare.vercel.app/examples/ag-ui) runs all of it.

## Same origin only

The agent calls the chat route on the page's own origin, as askdare's React entry does. It keeps the conversation's resume token in the page's `localStorage` under askdare's keys, so the conversation is shared with askdare's own chat on the same origin. Don't render it on one page with askdare's React entry or the AI SDK transport: each would load askdare's browser client.

## Requirements

`@ag-ui/client` 1.0.5 or later within 1, `rxjs` 7.8.1 or later within 7, `@boldare/askdare` of the same minor, and an askdare chat route on the same origin.

## License

MIT
