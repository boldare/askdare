# @boldare/askdare-ag-ui

## 0.2.0

### Minor Changes

- 8aa29ad: Needs `@boldare/askdare` 0.10: update the core and this add-on together. It is a minor version, not a patch, so an app that stays on 0.9 doesn't get it from its `^` range.

### Patch Changes

- d8f32c1: The site decides what happens while nobody is available. `handoff.unavailable` in `defineBot` has four options. Without it, one thing changes, and only for a bot with forms: the button while its form is open (below).
  
  - `hide`: `false` (default), `true` or `'button'`. While nobody is available, the server tells the chat in each answer that no person is offered, in a new `handoff.offer` event and in the history. With `true`, an answer whose check found nobody before its first model call also takes the `handoff` tool from the model, and tells it why. While that check is still running, the tool stays, and a call takes the usual steps of a handoff. With `'button'`, it keeps the tool. `true` loses messages from visitors who would have written, so prefer a form.
  - `form`: another of the bot's forms for a message left while nobody is available, or `false` for none. Default: `handoff.form`.
  - `message`: your words in place of the default text or the form's title. Plain text up to 500 characters, as one string, one per language, or a function that gets what `available` gets.
  - `link`: `{ url, label }`, or a function that returns one. `https:`, `mailto:` and `tel:` only.
  
  ```ts
  handoff: {
    form: 'contact',
    available: isOfficeHours,
    unavailable: {
      form: 'message',
      message: { en: 'We answer on weekdays from 9:00.', pl: 'Odpowiadamy w dni robocze od 9:00.' },
      link: { url: 'https://example.com/book', label: { en: 'Book a call', pl: 'Umów rozmowę' } },
    },
  }
  ```
  
  It needs `handoff.available`. The words are stored in the conversation with the outcome, and the history carries them. Don't put personal data in them. A function that throws, runs past `available`'s two seconds or returns something invalid is reported to `onError` by its name only, and the visitor gets the default text or no link. `askdare doctor` warns when the form for a message has no required email or phone field.
  
  **For every bot with forms,** pressing "Talk to a person" while the handoff's form is still open and unsent answers with that form, while the conversation's handoff count lasts. That is 30 days from the first time the server read or took the count, so it can end before 30 days have passed since the form was shown. It sends no request and takes no limit. Before, it said "You've already asked for a person".
  
  The protocol adds, in version 1, the `handoff.offer` event, `handoff.offered` in the history, `message` and `link` beside a handoff's state, and an optional `locale` in `POST /handoff`. Older clients ignore them. The AI SDK transport and the AG-UI agent don't carry them, and their parts and events are unchanged.
  
  New types: `HandoffUnavailable` and `HandoffLink`.
- Updated dependencies [6fd5c0e]
- Updated dependencies [4772544]
- Updated dependencies [7b7207f]
- Updated dependencies [020cdc3]
- Updated dependencies [8fc1138]
- Updated dependencies [480e07e]
- Updated dependencies [3d5ec90]
- Updated dependencies [5d81d63]
- Updated dependencies [9a8c2a5]
- Updated dependencies [269ee4f]
- Updated dependencies [6abca99]
- Updated dependencies [6d69c26]
- Updated dependencies [69203ec]
- Updated dependencies [9ca1f1d]
- Updated dependencies [6c60ba8]
- Updated dependencies [9fb7455]
- Updated dependencies [a94c799]
- Updated dependencies [d8f32c1]
- Updated dependencies [33ba7e3]
- Updated dependencies [4d63448]
- Updated dependencies [d195059]
- Updated dependencies [2e9c49c]
- Updated dependencies [bf83ccf]
- Updated dependencies [e87a8fa]
- Updated dependencies [b924284]
- Updated dependencies [14e8bce]
- Updated dependencies [b8649a3]
- Updated dependencies [115c91d]
- Updated dependencies [4327897]
- Updated dependencies [54ffc92]
- Updated dependencies [b600f45]
- Updated dependencies [71eb8de]
- Updated dependencies [984fb01]
  - @boldare/askdare@0.10.0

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
