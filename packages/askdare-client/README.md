# @boldare/askdare-client

**Private, never published.** Core's browser client and the protocol's validation, for askdare's adapters to other chat UIs: [`@boldare/askdare-ai-sdk`](../askdare-ai-sdk) and [`@boldare/askdare-ag-ui`](../askdare-ag-ui).

## Why it exists

[ADR-0043](../../docs/adr/0043-ai-sdk-and-ag-ui-adapters.md), decision 2: the adapters build on core's internal `ChatClient` (sessions with renewal and the human check, identity, resume inside the stream, history pages) and the protocol's validation, instead of a copy each. They aren't core's public API, so this package re-exports them from core's source, and each adapter's `tsdown` bundles it (`deps.alwaysBundle`). An adapter's `.d.ts` never names its types, and `scripts/check-dts-no-leak.mjs` fails on an import of it.

Nothing here may depend on an adapter's ecosystem (`ai`, AG-UI, React).

## What it exports

`src/index.ts`, by explicit re-export from `packages/askdare/src`:

- `ChatClient`, `ChatClientOptions`, `OutgoingMessage`, `UploadedFile`, `UploadResult` and `SessionRefused`.
- `browserStorage`, `memoryStorage` and `SafeStorage`.
- `PROTOCOL_EVENT_TYPES`, `ERROR_CODES`, `MESSAGE_END_REASONS`, every event type, `ProtocolEvent`, `ProtocolEventType`, `ErrorCode`, `MessageEndReason` and `FeedbackHandle`.
- `HistoryMessage`, `HistoryResponse`, `HistoryCitation`, `HistoryApproval`, `HistoryForm` and `ToolUi`.
- `ApprovalAnswer`, `ApprovalState`, `HandoffState`, `FormPurpose`, `FormState` and `ChatForm`.
- `parseEvent`, `prepareFile` with `UnsupportedFileError`, `formatText` and `isBasePath`.

And its own modules, with their tests:

- `prepareUploads` with `UploadRefused` and `UploadSource` reads a message's files from `data:` or `blob:` URLs and checks them against `config.attachments` (kinds, `maxPerMessage`, `maxBytes`) before any upload, as askdare's own chat does. Any other URL is refused and never fetched.
- `readFormReply` and `readHandoffReply`, with `PostReply`, `FormReply`, `HandoffReply` and `HandoffForm`, read what `ChatClient.post` resolves to for `/forms` and `/handoff`, as the widget's store does.
- `StepTools` holds each call's `tool.status` `done` until its step settles, with the call's `tool.ui` data (ADR-0043, finding 2). A `tool.ui` that comes after its call settled, as a bot with output checks sends it, is returned on its own, so the adapter replaces the call's `null` output.

`src/testing.ts`, for tests only, never for an adapter's runtime code: core's `fakeServer`, `echo` and `testConfig`, and the recorded streams below (`RECORDED_STREAMS`, `recordedStream`, `recordedEvents`, `recordedFrames`, `cutStream`, `streamResponse` and `recordedServer`, a `fakeServer` whose `POST /messages` answers with recorded streams).

## The streams

`streams/<feature>.sse` holds one raw SSE body per feature of ADR-0043, decision 7, as `ChatClient` reads it: the `: ok` comment, then each event with its `id:`. `src/streams.test.ts` checks that every one decodes without a dropped event and that its ids run 1, 2, 3 without gaps. Tokens and handles are placeholders (`resume-1`, `approval-1`, `form-1`, `feedback-1`), and message IDs are numbered (`msg-1`, `msg-2`).

Recorded from the site against the e2e mock model (`e2e/servers/mock-openai.mjs`), with the `support` bot:

| File | Message |
| --- | --- |
| `text.sse` | Plain text |
| `citations.sse` | `[cite]`: a citation with a URL and one without |
| `tool-card.sse` | `[card]`: `get_current_time` and its card |
| `replies.sse` | `[options]` |
| `handoff.sse` | `[handoff]`, with its form |
| `form.sse` | `[form]`: the lead form |
| `approval.sse` | `[book]`: the approval card |
| `approval-approved.sse` | The card approved |
| `approval-declined.sse` | The card declined |

Written by hand in the same wire format, for what the mock doesn't produce:

| File | Feature |
| --- | --- |
| `reasoning.sse` | Reasoning started and done |
| `tool-status.sse` | A status-only tool (`file_search`) |
| `tool-error.sse` | A failed tool |
| `end-<reason>.sse` | Each `message.end` reason, `end-completed.sse` to `end-aborted.sse` |
| `error-<code>.sse` | An `error` event for each error code, `error-invalid-input.sse` to `error-internal-error.sse` |

A resumed stream is built in tests: `cutStream` serves the first events from `POST /messages`, and the fake server's `/resume` the rest.

### Re-recording

Build the packages and the site, start the mock and the site as `playwright.config.ts` does (the mock on port 4110, `next start --port 3100` with the e2e environment), then:

```bash
node packages/askdare-client/scripts/record-streams.mjs
```

It writes the recorded files above. Restart the mock first, so conversation numbers start at 1. It isn't part of `pnpm check`.
