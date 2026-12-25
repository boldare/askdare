# @boldare/askdare-ai-sdk

## 0.1.0

### Minor Changes

- 3dee8ee: New package `@boldare/askdare-ai-sdk`: askdare's backend behind the AI SDK's `useChat`, AI Elements or assistant-ui's AI SDK runtime (ADR-0043). `askdareTransport({ config, storage, humanToken, fetch })` takes what `getChatConfig` returns and gives an `AskdareTransport`, a `ChatTransport<AskdareUIMessage>` for `useChat({ transport })`.
  
  - Each request sends only the newest user message, its text and files, or the answer to an approval card. Earlier messages, system messages, `body`, `headers` and `metadata` stay in the browser. `regenerate-message` and editing a sent message fail with `invalid_input`.
  - askdare's events arrive as UI message chunks: text, an empty reasoning part, citations as `source-url` or `source-document` parts, tool cards as `tool-<name>` parts with the card's data as `output`, reply options, handoff and forms as `data-askdare-replies`, `data-askdare-handoff` and `data-askdare-form` parts, and the end reason and rating handle in `metadata.askdare`.
  - An approval card is the AI SDK's own tool approval. Answer it with `addToolApprovalResponse` and `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses`. When the answer is refused or lost before anything starts, the card can be answered again.
  - Errors fail the stream with `AskdareError` (`code`, the message in the visitor's language when askdare has a text for it, `key`, `params`, `retryAfterMs`), which is `useChat`'s `error`.
  - A dropped connection resumes inside the same stream, so `reconnectToStream` answers `null`.
  - `loadHistory({ before })` rebuilds the conversation as `AskdareUIMessage[]` after a reload. `rate`, `submitForm`, `handoff`, `identify`, `setLocale` and `deleteConversation` make the same requests as askdare's own chat. The transport keeps no ratings in storage.
  - An answer the model wrote has `metadata.askdare.ai: true`, while it streams and from `loadHistory` (ADR-0045). It is absent for a bot with `transparency: { marking: false }`.
  - After a [live chat](https://askdare.vercel.app/docs/handoff#live-chat), `loadHistory` marks a team member's messages with `metadata.askdare.author: 'person'` and their `name` when the bot shows names. The transport doesn't carry live chat itself: messages fail with `live_chat` until the chat ends.
  
  The conversation is shared with askdare's own chat on the same origin. Your app shows the AI notice, renders answers as untrusted Markdown, keeps the chat accessible and renders the human check when the bot has one. Peers: `ai` `^7.1.0` and the same minor of `@boldare/askdare`. See [AI SDK UI](https://askdare.vercel.app/docs/ai-sdk).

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
