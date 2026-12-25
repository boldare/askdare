# @boldare/askdare-ag-ui

## 0.1.0

### Minor Changes

- 762ea0a: New package `@boldare/askdare-ag-ui`: askdare's backend behind AG-UI clients such as assistant-ui's AG-UI runtime and CopilotKit (ADR-0043). `new AskdareAgent({ config, storage, humanToken, fetch, ...agentConfig })` takes what `getChatConfig` returns and is an `AbstractAgent` from `@ag-ui/client` that runs in the browser.
  
  - Each run sends only the newest user message, its text and its image or document parts, or the answer to an approval interrupt. `tools`, `context`, `state`, `forwardedProps`, earlier messages and `threadId` stay in the browser. A run with nothing new to send, or a message it already sent, fails with `invalid_input`.
  - askdare's events arrive as AG-UI events: `REASONING_START` and `REASONING_END` without content, `TEXT_MESSAGE_*`, `TOOL_CALL_START` and `TOOL_CALL_END` without arguments with `TOOL_CALL_RESULT` once the step settles, and `CUSTOM` `askdare.citation`, `askdare.replies`, `askdare.handoff` and `askdare.form`. Text after a tool call is a message of its own. A run ends with `RUN_FINISHED` and `result: { reason, feedback?, ai? }`, or `RUN_ERROR` with `code` and `metadata.askdare`.
  - An approval card is an AG-UI interrupt with `reason: 'tool_call'`. Answer it with `resume: [{ interruptId, status: 'resolved', payload: { approved } }]`. `cancelled` declines, or sends the newest user message instead when there is one.
  - `connectAgent()` restores the conversation after a reload as `MESSAGES_SNAPSHOT`, with the interrupt when the latest card waits.
  - The first `threadId` continues the stored conversation. Another `threadId` starts a new one.
  - `loadHistory`, `rate`, `submitForm`, `handoff`, `identify`, `setLocale` and `deleteConversation` make the same requests as askdare's own chat.
  - An answer the model wrote has `ai: true` in `RUN_FINISHED.result`, and in `metadata.askdare` of the restored messages (ADR-0045). It is absent for a bot with `transparency: { marking: false }`.
  - After a [live chat](https://askdare.vercel.app/docs/handoff#live-chat), `loadHistory` marks a team member's messages with `metadata.askdare.author: 'person'` and their `name` when the bot shows names. The agent doesn't carry live chat itself: messages fail with `live_chat` until the chat ends.
  
  The conversation is shared with askdare's own chat on the same origin. Your app shows the AI notice, renders answers as untrusted Markdown, keeps the chat accessible and renders the human check when the bot has one. Peers: `@ag-ui/client` `^1.0.5`, `rxjs` `^7.8.1` (install the one `@ag-ui/client` pins) and the same minor of `@boldare/askdare`. See [AG-UI](https://askdare.vercel.app/docs/ag-ui).

### Patch Changes

- Updated dependencies [d3543f4]
- Updated dependencies [1db0ae9]
- Updated dependencies [68cf30f]
- Updated dependencies [07a12ab]
- Updated dependencies [b3fafa0]
- Updated dependencies [b632d73]
- Updated dependencies [d9496ce]
- Updated dependencies [04af9b6]
- Updated dependencies [11adc90]
- Updated dependencies [178cb6b]
- Updated dependencies [4b4a51f]
- Updated dependencies [f7c10d9]
- Updated dependencies [d9496ce]
- Updated dependencies [25bd345]
- Updated dependencies [7620fda]
- Updated dependencies [7620fda]
- Updated dependencies [4b4a51f]
- Updated dependencies [86e0e1e]
  - @boldare/askdare@0.9.0
