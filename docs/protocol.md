# Wire protocol (version 1)

This is how the askdare server streams a chat turn to its clients: the widget's iframe app and `@boldare/askdare/react`. The protocol belongs to askdare; raw OpenAI stream events are never forwarded ([ADR-0002](adr/0002-openai-only-no-leaked-types.md)).

Source of truth: `packages/askdare/src/protocol/`.

## Endpoints

Every path sits under the route's base path: `/api/chat` by default, or `basePath` in `createChatHandler`. Any other path or method answers `404`.

| Method and path | Token | Purpose |
| --- | --- | --- |
| `GET /widget.js` | None | The loader script for your pages. `?bot=<id>` adds that bot's launcher look |
| `GET /embed/<bot>` | None | The chat document in the iframe. `?lang=<tag>` carries the embedding page's language for `locale: 'auto'`, `?mode=inline` marks a chat inside the page, and `?theme=<name>` and `?scheme=<auto\|light\|dark>` pick one of the bot's looks and the color scheme ([Themes](themes.md#several-looks-for-one-bot)); an unknown look shows the bot's own. A bot's `embedPath` gets the same parameters, only as the bot lists them |
| `GET /config/<bot>` | None | The bot's public configuration in one language, for switching the chat's language in place. `?lang=<tag>` picks the language for `locale: 'auto'` |
| `GET /theme/<bot>.css` | None | The bot's theme and `widget.css`, with a content hash in `?v=`. `?theme=<name>` serves one of its looks, `404` for a name it doesn't list; `?scope=inline` the stylesheet for a chat inside a page |
| `GET /assets/<file>` | None | The chat's script and stylesheet, and the preset fonts |
| `POST /session` | None | Starts or renews a visitor's session and answers an access token ([Identity](#identity)), with the visitor's consent for a bot that asks for it ([Consent](#consent)) |
| `POST /messages` | Access token | Sends a message and answers with the event stream ([Events](#events)) |
| `POST /history` | Access token | The visible messages of the visitor's conversation |
| `POST /resume` | Access token | The rest of an answer whose stream dropped, as an event stream ([Resuming an answer](#resuming-an-answer)) |
| `POST /feedback` | Access token | Rates one answer ([Feedback](#feedback)) |
| `POST /handoff` | Access token | Asks for a person, from the chat's button ([Handoff](#handoff)) |
| `POST /forms` | Access token | Sends a form shown in the chat ([Forms](#forms)) |
| `POST /live` | Access token | Reads a live chat and writes to the person in it ([Live chat](#live-chat)) |
| `POST /handoff/<name>` | The vendor's signature | The live channel's inbound events, for the vendor only ([Live chat](#live-chat)) |
| `DELETE /conversation` | Access token | Deletes the visitor's conversation, and its files when the bot accepts attachments |
| `POST /attachments` | Access token | Uploads one file ([Attachments](#attachments)) |
| `POST /transcriptions` | Access token | Transcribes one dictation ([Dictation](#dictation)) |
| `POST /doctor` | Doctor token | Checks the setup for `askdare doctor` ([Diagnostics](#diagnostics)) |

- **`POST /messages`** takes `{ "botId", "text", "resumeToken"?, "attachments"?, "context"?, "locale"?, "approval"? }`. Without `resumeToken`, the server starts a new conversation and sends `conversation.created`. `locale` is the visitor's language tag, passed to the bot's instructions. `approval` answers a card in place of a message (see [Approving a call](#approving-a-call)).
- **`POST /history`** takes `{ "botId", "resumeToken", "before"? }` and answers `{ "messages": [{ "id", "role", "text", "citations", "attachments", "feedback"?, "ai"?, "replies"?, "ui"?, "handoff"?, "forms"?, "approval"?, "at"? }], "before"?, "handoff"? }`, where `attachments` is a count, `feedback` is the answer's rating handle (see [Feedback](#feedback)), `replies` are the options of the latest answer (see [Reply options](#reply-options)), `ui` are the tool payloads of an answer (see [Tool UI](#tool-ui)), `handoff` is the state of a handoff recorded after an answer (see [Handoff](#handoff)), `forms` are the forms shown under an answer (see [Forms](#forms)) and `approval` is the call an answer asked the visitor to approve (see [Approving a call](#approving-a-call)). `at` is when the conversation store wrote the message, in epoch milliseconds ([ADR-0058](adr/0058-message-times.md)), absent when the store doesn't know (OpenAI Conversations, an imported conversation). A person's message in a live chat has `author: "person"` and, when the bot shows names, `name` (see [Live chat](#live-chat)). The top-level `handoff: { "offered" }` comes on the latest page of a bot that hides the offer of a person while nobody is available (see [While nobody is available](#while-nobody-is-available)). It answers one page of the conversation, oldest message first (see [History pages](#history-pages)).
- **`POST /resume`** takes `{ "botId", "resumeToken", "messageId", "after" }` and answers an event stream: the answer's events after `after`, then the live ones (see [Resuming an answer](#resuming-an-answer)).
- **`DELETE /conversation`** takes `{ "botId", "resumeToken" }` and answers `204` with no body.
- **`GET /config/<bot>`** answers the same public configuration the chat document carries: texts, greeting, starters, theme variants, the bot's forms (see [Forms](#forms)), `handoff: true` when the chat shows the "Talk to a person" button (see [Handoff](#handoff)), `handoffUnavailable: { "hidesButton", "afterMissed"? }` beside it for a bot with `handoff.unavailable`, also without the button for a bot with `afterMissed` (see [While nobody is available](#while-nobody-is-available)), `liveJoin: { "checkSeconds"? }` for a bot whose conversations a person from the team may join though nobody asked, with `checkSeconds` only when the chat should look for them (see [Live chat](#live-chat)), `consent: { "when", "text", "privacyUrl"? }` for a bot that asks for consent before the chat (see [Consent](#consent)), `widget.times` with every option set (where and how the chat shows when messages were written, ADR-0058) and the other widget settings, never the model, instructions, tools or vector stores. For a bot with `locale: 'auto'`, `?lang=` picks the language; without it, the browser's `Accept-Language` does, then English. A bot with a fixed locale ignores `lang`. An invalid tag answers `400` with `invalid_input`, an unknown bot `404`. Responses are cached for five minutes (`no-cache` in development) and vary by `Accept-Language`. `Content-Language` names the language the texts are written in, for the chat document's `lang`: the visitor's when the bot has texts for it, else English for a language without a built-in dictionary.
- **Same origin only.** Every `POST` and `DELETE` except `/doctor` and a live channel's `/handoff/<name>` refuses cross-site requests with `401`. The API serves the chat's own iframe, which runs on the same origin.

## History pages

A long conversation comes back in pages of whole turns, newest page first ([ADR-0024](adr/0024-conversation-store.md), decision 7):

- **The latest page.** Without `before`, `POST /history` answers the latest page, as it did before paging. Clients that never send `before` keep working and see the latest page only.
- **Older pages.** When older messages exist, the answer has `before`. Send it back as `before`, with the same `botId` and `resumeToken`, for the page before. The oldest page has no `before`.
- **Whole turns.** A page is about 100 stored items and is extended back to the visitor message that starts its oldest turn, so a turn (a visitor message and the answers to it) is never split between pages. Each page starts with a visitor message, except the oldest when the conversation starts otherwise, and except after a single turn of more than about 800 stored items (hundreds of tool calls), which is split rather than read without end.
- **What pages carry.** Every answer has its own cards (`ui`) and rating handle on whichever page it is. Only the latest answer has `replies`, so only the latest page can. With output checks, an answer shows on its page only once it is settled ([ADR-0022](adr/0022-guardrails-implementation.md)).
- **The cursor.** `before` is opaque, at most 4,096 characters, and valid as long as a resume token (30 days by default), for its conversation only. A cursor that is forged, expired or from another conversation, even the same visitor's, answers `400` with `invalid_input` and the key `error.history`; load the latest page again. The resume token still decides who may read the conversation: a cursor grants nothing on its own.
- **Between pages.** New turns land on the latest page and don't shift older pages, so a client keeps the cursors it has while the conversation goes on.

Older clients ignore `before` in the answer, so paging is additive in protocol version 1.

## Resuming an answer

A visitor's connection can drop in the middle of an answer: a train tunnel, a phone switching networks, a proxy timeout. The answer goes on being written on the server, and the client can pick it up where it stopped ([ADR-0027](adr/0027-stream-resume.md)).

- **Sequence numbers.** Every event frame of `POST /messages` and `POST /resume` carries an SSE `id:` with the event's sequence number in its turn: 1 for the turn's first event, then one more for each event, without gaps. Comments (`: ok`, `: ping`) carry none. Keep the `id` of the last event you received.
- **The request.** `POST /resume` takes `{ "botId", "resumeToken", "messageId", "after" }`: the conversation's resume token, the `messageId` of the answer's `message.start`, and `after`, the last sequence number received (`0` for none). `messageId` is 1 to 128 characters; `after` is a whole number from `0`. The client reads the answer with `fetch`, as it does `POST /messages`, so there is no `Last-Event-ID` header.
- **The answer.** An event stream with the same headers and framing as `POST /messages`: the answer's events after `after` in order, then the live ones as the server writes them, until `message.end` or `error`. Each event comes once, with the sequence number it had on the first stream, so appending what arrives to what was shown continues the answer without duplicates. When `after` is already the answer's `message.end` or `error`, the stream ends at once, empty.
- **A stream that ends without `message.end` or `error`.** The answer's events expired or could no longer be kept, the answer ran out of time without ending, or the connection dropped again. Resume again; a `404` then says the answer can't be resumed.
- **`404` with `not_found`.** The answer is unknown, its events expired (a few minutes after the answer's last event: the bot's turn timeout plus one minute), the conversation isn't the visitor's or no longer exists, the resume token is invalid, or the server keeps no turn log. Reload the history instead: a finished answer is there.
- **Who can resume.** The answer is found from the conversation in the resume token, never from the request alone, and the token must belong to the visitor or signed-in user of the access token. A `messageId` from another conversation, even the same visitor's, answers `404`.
- **Before `message.start`.** Without its `messageId`, a client can't resume. Reload the history.
- **Where it works.** The answer resumes when the reconnect reaches a server that has its events: with the default in-memory log, the same instance; with a shared log such as `upstashTurnLog()`, any. See [Configuration](route-handler.md#resume).
- **Rate limit.** 30 resumes per visitor per minute, then `429` with `rate_limited`.

What askdare's own chat does, in the widget, inside a page and with the headless API:

- **When.** A stream of `POST /messages` or `POST /resume` that ends without `message.end` or `error`: the connection dropped, it failed, or the watchdog gave up. A turn the chat stopped itself (the chat unmounted, or switched languages) is not resumed.
- **How often.** After half a second, then 2 and 8 seconds: three attempts in a row that bring nothing new, at most ten for one answer, so a connection that keeps dropping stays well under the rate limit. Meanwhile the chat's status says "Reconnecting…" (`status.reconnecting`), which screen readers hear politely.
- **Duplicates.** Events whose `id` is not above the last one received are ignored, so text already shown is never shown twice.
- **Giving up.** On any answer other than `200` (`404`, `429` or another), after the attempts, or without a `messageId`, it loads the latest page of the history. When the history's last turn is the visitor's message with an answer after it, that answer replaces the one shown; otherwise the chat shows the connection problem, and the answer shows on the next load.

Older clients ignore the `id:` field, and the endpoint is new, so resuming is additive in protocol version 1.

## Transport

- **Request:** `POST` with a JSON body and a `Bearer` access token. No cookies.
- **Response:** Server-Sent Events. Clients read them with `fetch` and a `ReadableStream`, because `EventSource` can't send a POST body.
- **Response headers:**
  - `Content-Type: text/event-stream; charset=utf-8`
  - `Cache-Control: no-cache, no-transform`
  - `X-Accel-Buffering: no`
  - `x-askdare-protocol: 1`
- **Framing:** one event per frame: `id: <sequence number>`, then `event: <type>`, then `data: <json>`, then a blank line. The JSON always repeats `type`. The `id` is the event's sequence number in its turn, for [resuming](#resuming-an-answer).
- **First byte:** the server sends a comment (`: ok`) before contacting OpenAI. Heroku requires a first byte within 30 s.
- **Heartbeat:** a `: ping` comment every 15 s, on a timer that is independent of model output. Heroku closes connections after 55 s without bytes.

## Events

| Type | Payload | Meaning |
|---|---|---|
| `conversation.created` | `resumeToken` | A new conversation started; store the token to resume it later |
| `user.ack` | `messageId` | The server accepted the user's message and assigned it this ID |
| `message.start` | `messageId` | The assistant started a reply |
| `reasoning` | `messageId`, `state: started \| done` | The model is thinking; show a status, never content |
| `text.delta` | `messageId`, `delta` | Append text to the reply (markdown) |
| `citation` | `messageId`, `index`, `title`, `url?` | Source for marker `[index]`; `url` is http(s) only |
| `tool.status` | `messageId`, `callId`, `name`, `state: running \| done \| error` | A tool ran; arguments and results stay on the server. `name: file_search` is the knowledge base search |
| `tool.ui` | `messageId`, `callId`, `name`, `data` | What a tool picked from its result for the visitor ([Tool UI](#tool-ui)); after the step's `tool.status` events, at most four per answer |
| `replies` | `messageId`, `items` | Options the visitor can click instead of typing ([Reply options](#reply-options)); at most once, before `message.end` |
| `handoff` | `messageId`, `state`, `message?`, `link?` | Where a handoff the model asked for stands ([Handoff](#handoff)); `requested`, then the final state. While nobody is available, the site's words and link ([While nobody is available](#while-nobody-is-available)) |
| `handoff.offer` | `messageId`, `offered` | Whether a person is offered under this answer, for a bot that hides the offer while nobody is available ([While nobody is available](#while-nobody-is-available)). Once, right before `message.end` |
| `form` | `messageId`, `callId`, `name`, `handle`, `purpose` | A form to show under the answer ([Forms](#forms)); after the step's `tool.status` events |
| `tool.approval` | `messageId`, `callId`, `name`, `summary`, `handle` | A tool call that waits for the visitor's approval ([Approving a call](#approving-a-call)); at most one per answer, after the step's other events, and the answer ends after it |
| `message.end` | `messageId`, `reason`, `resumeToken?`, `feedback?`, `ai?` | The reply finished. A resumed conversation gets a fresh `resumeToken`, so it stays reachable 30 days after its last message. For a bot that asks for consent, every turn brings one, a conversation's first included ([Consent](#consent)). `feedback` is the answer's rating handle, when answers can be rated. `ai: true` marks an [answer generated by AI](#answers-generated-by-ai). Reasons: `completed`, `max_steps`, `max_output_tokens`, `timeout`, `content_filter`, `aborted` |
| `error` | `code`, `message`, `retryAfterMs?`, `key?`, `params?` | The turn failed; `message` is safe to show ([keys and parameters](#error-keys-and-parameters)) |

## Answers generated by AI

`ai: true` says that the model wrote the answer's text ([ADR-0045](adr/0045-ai-transparency.md)). It comes on `message.end` while the answer streams, and on the same answers in `POST /history`. `true` is its only value, and it names neither the model nor the provider.

- **A redacted answer keeps the mark** (`onOutput` with `redact`).
- **No mark** on an answer without text; on one that ended with `error` instead of `message.end`; on a message a person wrote in a [live chat](#live-chat); or on anything of a bot with `transparency.marking: false`. A missing mark therefore doesn't say that a person wrote the text.
- **Clients** ignore any other value of `ai` and keep the event or the message. askdare's own sets `ai-disclosure="ai-autonomous"` on the answer's element.

Older clients ignore the field, so it is additive in protocol version 1.

## Attachments

When a bot has `attachments` enabled, files travel separately from the message:

1. `POST /attachments` with the raw file as the body (`Content-Type: application/octet-stream`), the `Bearer` token, and two headers: `x-askdare-bot` (bot ID) and `x-askdare-filename` (URL-encoded name). The server detects the type from the bytes, uploads the file to OpenAI and answers `{ "attachment": { "id", "kind": "image" | "pdf", "name", "size" } }`.
2. `POST /messages` with `"attachments": ["<id>", …]` next to `text`. `text` may be empty when files are attached.

`id` is an encrypted handle bound to the bot and the visitor, valid for 1 hour. OpenAI file IDs never reach clients, and the server refuses raw file IDs. History (`POST /history`) reports only how many files a message had.

## Dictation

When a bot has `voice` enabled, `POST /transcriptions` takes a recording as the raw body (`Content-Type: application/octet-stream`) with the `Bearer` token and two headers: `x-askdare-bot` (bot ID) and `x-askdare-languages` (comma-separated language tags, used as hints). It answers `{ "text": "…" }`. Clients put the text in the message field for the visitor to check; nothing is sent to the model.

## Feedback

When the app sets `onFeedback` and the bot allows it, every answer comes with a rating handle: in `message.end` while it streams, and on the same answers in `POST /history`. An answer that output checks replaced has none, after a reload either ([ADR-0022](adr/0022-guardrails-implementation.md)). A handle is `{ "handle", "key" }`:

- `handle` is opaque and encrypted, bound to the bot and to the visitor or signed-in user. It holds the conversation and the answer, which the client never sees.
- `key` is a hex string that stays the same for the answer across reloads, so a client can remember the visitor's own rating.

`POST /feedback` takes `{ "botId", "feedback", "rating", "comment"? }` with the `Bearer` token, where `feedback` is the `handle`, `rating` is `"up"`, `"down"` or `null` to take a rating back, and `comment` holds at most 500 characters. It answers `204` with no body. A handle of another visitor, another bot or a forged one answers `404`, as does a bot whose answers can't be rated. Ratings are limited per visitor (`429`).

## Reply options

An answer can offer a few options the visitor clicks instead of typing ("Yes, book it", "Show prices"). With `widget.replies: 'suggest'`, the model suggests them through the built-in tool `suggest_replies`, and the server answers that call itself. They come in a `replies` event, `{ "messageId", "items": ["…"] }`, sent at most once per answer, before its `message.end`. After a reload, `POST /history` returns them as `replies` on the latest answer, as long as the visitor hasn't written since ([ADR-0015](adr/0015-reply-options.md)). How to use them in a bot: [Reply options](reply-options.md).

- **Limits.** One to four items, each trimmed, on one line, 1 to 80 characters (UTF-16 code units), all different, with nothing the visitor can't see (control, format, private-use or unassigned characters; the zero-width joiner in emoji is fine), and without links: no scheme such as `https://` or `mailto:`, no `www.`, no IP address and no domain name such as `example.com`. The server drops items that break these rules and sends no event when none is left; clients refuse an event that breaks them.
- **Plain text.** Show each item as text, never as Markdown or HTML.
- **Only under the latest answer.** Hide the options as soon as the visitor sends anything.
- **A click is a message.** Send the item's text through `POST /messages` like typed text. The server can't tell the difference, and nothing else travels with it.

Older clients ignore the event, so it is additive in protocol version 1.

## Tool UI

A tool can pick fields from its result for the visitor to see as a card, list or table, drawn by a component the site registers ([ADR-0017](adr/0017-tool-renderers.md)). The payload comes in a `tool.ui` event, `{ "messageId", "callId", "name", "data" }`: `callId` is the same opaque ID as in `tool.status`, `name` is the tool's name, which picks the component, and `data` is whatever the tool's `ui` function returned. The events of a step come once all its calls are done, in call order, before the model writes on. After a reload, `POST /history` returns them as `ui: [{ "callId", "name", "data" }]` on the answer they belong to, for every answer, not only the latest; a turn that ended without a visible answer has none to carry them. How to define them: [Tools](tools.md#cards-for-the-visitor).

- **Limits.** `data` is plain JSON (objects, arrays, strings, finite numbers, booleans and `null`, but not `null` alone), at most 8 KB (8,192 bytes of UTF-8 JSON) and at most 8 levels of arrays and objects. An answer carries at most four, each `callId` once. The server drops a payload that breaks a limit whole and never cuts one; clients ignore an event that breaks one, and refuse a history that does.
- **Never a failed call.** A call that failed, timed out or returned too much data sends no `tool.ui`.
- **Never as HTML.** Render `data` with your own components as text, and links through a URL check; no client renders it as Markdown or HTML.
- **A click is a message.** A component acts only by sending a visitor message through `POST /messages`, as a reply option does.

Older clients ignore the event, so it is additive in protocol version 1.

## Handoff

A bot with `handoff` in `defineBot` can pass the conversation to a person: the model through the reserved tool `handoff`, the visitor through the chat's "Talk to a person" button ([ADR-0030](adr/0030-handoff.md)). The handoff is one-way: the request reaches a person through the app's `onHandoff`, who answers outside the chat, usually by email.

The bot's public configuration (`GET /config/<bot>` and the chat document) carries `handoff: true` when the visitor's button is on (`handoff` without `button: false`), and nothing else of the bot's handoff settings: its limits, `content`, availability check, form and the app's transports stay on the server. Without the field, a client shows no button. It is additive in protocol version 1; older clients ignore it.

For a bot with `handoff.unavailable` and the button on, the configuration also carries `handoffUnavailable: { "hidesButton", "afterMissed"? }`, and so does a bot with `unavailable.afterMissed` and the button off. `hidesButton` is `true` for `hide: true` and `'button'`. `afterMissed` is `true` for a bot with the option and absent otherwise: a client then reads the latest history page once after a missed chat (see [While nobody is available](#while-nobody-is-available)). With it, a client shows the button only once an answer or the history says a person is offered, so it never shows and then goes during the first answer. A client sends `locale` with a press for such a bot. Neither field says whether anyone is available, since the configuration is cached and the same for every visitor. Older clients ignore it.

The chat shows where a handoff stands, in one of six states:

| State | Meaning | Text |
| --- | --- | --- |
| `requested` | Running, or waiting for its form | `handoff.connecting` |
| `sent` | Delivered to the app's `onHandoff` | `handoff.sent` |
| `saved` | Nobody was available, or the delivery failed, and the form's values went to `onLead` | `handoff.saved` |
| `unavailable` | Nobody was available and there was no form to leave a message in | `handoff.unavailable` |
| `failed` | The delivery failed and nothing saved the request | `handoff.failed` |
| `limited` | A handoff limit refused it | `handoff.limited` |

Show the state in plain text, never as Markdown.

- **From the model.** When the model calls the tool, the answer's stream carries `handoff` events: `{ "messageId", "state": "requested" }` as soon as the call is seen, then the final state once the step's calls are done, before the model writes on. When the bot collects contact details, a [`form`](#forms) event follows `requested` instead of a final state, and the final state comes from the form's submission.
- **From the button.** `POST /handoff` takes `{ "botId", "resumeToken", "locale"? }` with the `Bearer` token and runs no model call. Nothing in the body chooses the reason, the recipient or the content. `locale` is the visitor's language, as `POST /messages` sends it: the server uses it for the site's availability check, its words, the form and the report, and the bot's own language without it. An invalid tag answers `400` with `invalid_input`, as on `POST /live`. Show the button only once a conversation exists. It answers `200` with `{ "state", "form"?, "message"?, "link"? }`:
  - the final state, such as `{ "state": "sent" }`;
  - or `{ "state": "requested", "form": { "name", "handle", "purpose" } }` when the visitor has to fill in a form first: `name` picks its description from the configuration, `handle` goes to `POST /forms`, and `purpose` is `handoff` (contact details) or `message` (nobody is available: show `handoff.unavailableTitle` above the form, or `message` when it comes). Only `requested` comes with a form.
  - While the handoff's form is still open and unsent, a press answers with that form, a fresh handle in the language the form was shown in, and the words stored with it. It sends no request and takes no limit. The server finds the form only for a bot with forms, and while the conversation's handoff count lasts: 30 days from the first time it read or took that count, which can be the conversation's first answer. So it may stop finding an open form before 30 days have passed since the form was shown. A press then takes the steps of a handoff again.
- **After a consent note.** For a bot that asks for consent, the answer adds `resumeToken` when the request stored the note of the visitor's consent first ([Consent](#consent)).
- **A limit is a state.** A handoff over the bot's limits answers `200` with `limited`, which the chat shows. The endpoint's own burst limit still answers `429`. A bot without handoff answers `404`.
- **History.** After a reload, `POST /history` returns `handoff: { "state", "message"?, "link"? }` on the answer the handoff was recorded after; for the button, on the latest answer at that time.

```text
event: handoff
data: {"type":"handoff","messageId":"msg_1","state":"requested"}

event: handoff
data: {"type":"handoff","messageId":"msg_1","state":"sent"}
```

```json
{ "state": "requested", "form": { "name": "contact", "handle": "eyJhbGciOiJkaXIi…", "purpose": "message" } }
```

Older clients ignore the event, the history field and the endpoint (an old widget has no button), so handoff is additive in protocol version 1.

### While nobody is available

A bot with `handoff.unavailable` decides what happens while its `available` check says nobody is there ([ADR-0056](adr/0056-when-nobody-is-available.md), [While nobody is available](handoff.md#while-nobody-is-available)).

- **The site's words.** When a request finds nobody available, the `handoff` event, `POST /handoff`'s answer and the history's `handoff` may carry `message` and `link`: in a `handoff` event with the final state, or a second `requested` right before the `form` event of a message form. `message` is plain text of 1 to 500 UTF-16 code units, trimmed, with line feeds but no other control character. Show it in place of `handoff.unavailable`, or of `handoff.unavailableTitle` above a form for a message. `link` is `{ "url", "label" }`: `url` is `https:` (with a host), `mailto:` or `tel:`, without a user name or password, at most 2,048 characters, with no whitespace or control character, and `label` is plain text on one line, 1 to 120 characters. Both come from the site's code, never from the model. A client checks the link again with the same rules, shows it as plain text, and opens it in a new tab without a referrer. The schemas don't tie the words to a state: the server sends them only for a request that found nobody available. After a reload and a language switch, the history keeps them in the language they were sent in.
- **Whether a person is offered.** For a bot with `hide` (`true` or `'button'`), each answer ends with a `handoff.offer` event, `{ "messageId", "offered" }`, right before `message.end`: the answer of a check the server made beside that answer, with the visitor's language. The latest history page (without `before`) carries `handoff: { "offered" }` at the top, from a check made for that read, with the bot's own language. It holds until the next answer or reload. The server decides a press sent meanwhile again, whatever this answer said. While the handoff's form is still open and unsent, the press answers with that form and its words and takes no steps. A turn that ends with `error` sends none.
- **`POST /live`** may carry `message` and `link` by the same rules. This server doesn't send them yet, also not after a missed chat.
- **After a live chat nobody joined.** For a bot with `afterMissed`, the server stores its offer with the `missed` note. The history then has an entry of its own right after the message with the newest `missed` notice: an `assistant` message with empty text and no `author`, whose `handoff` is `requested` with the message form under it in `forms` (`purpose: "message"`), or `unavailable` without a form, with the words. Once the form is sent, its `handoff` is `saved` or `failed`. Until the visitor's next message it is the latest answer: a press then, and a live chat that press opens, show on it, as on any latest answer. It never has `feedback`, `ai`, `replies`, `ui` or `approval`. Since `POST /live` sends no words, a client that sees `missed` reads the latest history page once and shows that entry where it is. A press while its form is open answers with that form, as for any open message form.
- **askdare's own chat,** in the widget, inside a page and with the headless parts, hides its button while the latest answer or the history says nobody is offered. For a bot whose public configuration has `handoffUnavailable.hidesButton`, it shows the button only once an answer or the history says a person is offered. It sends `locale` with a press only for a bot with `handoffUnavailable`. While the handoff's form is open and unsent among the messages shown, a press brings the visitor to it and sends no request. For a bot with `handoffUnavailable.afterMissed`, a `POST /live` read that moves the chat from `waiting` to `missed` is followed by one read of the latest history page of the conversation it shows, and the offer goes in after the missed line. A failed read, or a page without the offer yet, changes nothing, and a reload shows it.

```text
event: handoff
data: {"type":"handoff","messageId":"msg_1","state":"unavailable","message":"We answer on weekdays from 9:00.","link":{"url":"https://example.com/book","label":"Book a call"}}

event: handoff.offer
data: {"type":"handoff.offer","messageId":"msg_1","offered":false}
```

Older clients skip the event and drop the fields, so they are additive in protocol version 1.

## Live chat

A bot with `handoff.live` hands the chat itself to a person, who writes to the visitor in the same window from the team's tool ([ADR-0044](adr/0044-live-chat.md)). It adds four states after `requested`, in the `handoff` event, in `POST /handoff`'s and `POST /forms`'s answers and in the history's `handoff.state`:

| State | Meaning | Line in the conversation |
| --- | --- | --- |
| `waiting` | The request reached the team's live chat and nobody has written yet; the bot is silent | `handoff.asked` |
| `live` | A person wrote in the conversation; the bot is silent | `handoff.joined`, or `handoff.joinedName` with a name |
| `ended` | The person ended it, or nobody wrote for the bot's `idleMinutes`; the bot answers again | `handoff.ended`, or `handoff.endedName` with a name |
| `missed` | Nobody wrote within the bot's `waitMinutes`; the bot answers again | `handoff.missed` |

A live handoff ends `waiting` where a one-way one ends `sent`: the model's call, the button's answer and a form's `handoff`. While it is `waiting` or `live`, the history keeps the state on the answer it was asked under, and a later state replaces it there; a chat long enough to push that answer off the latest page leaves the page without a state, so a client of a bot with live chat reads `POST /live` once on load. A chat that a person from the team joined though nobody asked ([ADR-0055](adr/0055-live-chat-from-the-console.md), decision 8) starts with `live` and no request. Its state goes on the newest answer before the person's first message, as a press of the button would, and its line follows the message before it.

**What happened, in the history.** Any history message may carry `notices`: the changes of a live chat that came after it and before the next message, oldest first, 1 to 8 of `{ "state", "at", "name"? }`. `state` is `waiting`, `live`, `ended` or `missed`, `at` the time it happened in epoch milliseconds, and `name` (plain text on one line, 1 to 64 characters, only when the bot shows names) the person who joined (`live`, the author of the first message after it) or who wrote last (`ended`). The server reads them from the conversation's state notes and leaves out the copies a long chat makes of them, so a reload gives the same lines on the same messages. `POST /live` answers carry none: a client adds a line when it sees the state change, with its own clock, and reads the stored ones on its next history load.

```json
{ "id": "item_7", "role": "assistant", "text": "Bye!", "citations": [], "attachments": 0, "author": "person", "name": "Anna", "notices": [{ "state": "ended", "at": 1797847260000, "name": "Anna" }] }
```

### `POST /live`

Takes `{ "botId", "resumeToken", "after"?, "text"?, "locale"? }` with the `Bearer` token, and the same-origin check of every endpoint. It answers `200` with `{ "state", "messages", "after"?, "message"?, "link"? }`, where `message` and `link` are the site's words by the rules of [While nobody is available](#while-nobody-is-available), not sent by this server yet:

- **`state`** is the conversation's live state, the timeouts applied: `waiting`, `live`, `ended` or `missed`. A conversation without a live chat answers `ended`.
- **`messages`** are the person's messages after `after`, oldest first, as history messages with `author: "person"`: `{ "id", "role": "assistant", "text", "citations": [], "attachments": 0, "author": "person", "name"?, "avatar"?, "at"? }`, where `at` is when the store wrote the message, as in the history. Without `after`, those of the current live chat. The visitor's own messages aren't echoed back. `text` is untrusted Markdown of at most 4,000 UTF-16 code units (JavaScript's `length`), rendered through the answers' sanitizer; `name` is plain text on one line, 1 to 64 characters, sent only when the bot shows names. `avatar` is the person's picture, sent only when the bot shows names and the live channel sent one from its `avatarOrigins`: an `https:` URL of at most 512 characters, of letters, digits and `-._~/%?=&+:` after the host. Show it with no referrer, and only on a person's message; any other message with `name` or `avatar` is refused.
- **`after`** is the newest item's ID: send it back as `after` on the next read. An answer holds the newest 100 messages, and an old cursor is looked for in about 250 items, so a client that didn't read for longer loads the history instead. Opaque, at most 256 characters; absent while the conversation is empty.
- **`text`** is the visitor's message to the person, sent to the team's tool and stored, answered without a turn. Trimmed, it must have 1 to the bot's `maxInputChars` characters (`400`, key `error.messageLength`). Outside `waiting` and `live` it is refused with `409` and the code `live_chat`. When the team's tool refuses it, the answer is `502` with `upstream_error` and nothing is stored: send it again. A bot's input checks run first, as for `POST /messages`: a blocked message answers `422` with `content_blocked`, and one whose check outlasts the turn's deadline `504` with `timeout`; either way it was neither sent nor stored, so take it out of the conversation and show the error. Once the server has the request, the message is delivered although the client disconnects: a client that got no answer can't know, and sending it again may deliver it twice. In a browser, send it with `keepalive: true` (up to 64 KB), so it outlives the page.
- **Send one `text` at a time.** The server promises no order between two requests that run at once: a bot's input checks take varying time, so the later message may reach the person first. Show each message at once, but wait for the answer to one, whatever it is, before you send the next.
- **`locale`** is the visitor's language for the bot's `onInput`, as in `POST /messages`. Only read with `text`; the bot's own language without it.

A bot without live chat answers `404`. Reads and messages have their own limits: about 60 requests a minute per visitor and 600 per IP address, and the bot's `handoff.live.limits` for messages per visitor, per IP and per conversation. Over a limit, the answer is `429` with `rate_limited`. The chat reads every 3 seconds while the state is `waiting` or `live` and the page is visible, and every 15 seconds after 20 quiet reads in a row. With `liveJoin.checkSeconds` in the public configuration, it also reads before any chat, to learn that a person joined though nobody asked: every `checkSeconds` while it knows of no live chat, a conversation exists, the page is visible and no answer streams, for 10 minutes after the last message, and once at once when the page shows again. Such a read that finds `live` puts the state on the latest answer or reply, never on the visitor's own message, and adds the line of the person joining after it. One that finds `ended` or `missed` changes no state.

```json
{ "state": "live", "messages": [{ "id": "item_7", "role": "assistant", "text": "Hi, I'm here to help.", "citations": [], "attachments": 0, "author": "person" }], "after": "item_7" }
```

### `POST /messages` while a person is asked or writing

Answers `409` with the code `live_chat` and no stream: the message goes through `POST /live`. The bot runs no model call until the chat is `ended` or `missed`. In a rare race, a chat that opens between that check and the turn's start ends the stream with a single `error` event with `live_chat` instead.

For a bot with live chat, one writer holds a conversation at a time: `POST /handoff` and `POST /forms` answer `429` with `rate_limited` while an answer is still on its way, and open nothing; ask again once it has ended.

### The inbound route

`POST <basePath>/handoff/<name>` belongs to the live channel named `<name>`, such as Slack's, and is called by its vendor, never by the chat. It has none of the chat's checks: only the channel verifies the vendor's signature, and answers as the vendor expects. A refused request answers `401` and applies nothing. The body is capped at 64 KB and requests are limited per IP. While the kill switch is on, every request answers `503` with `bot_unavailable` and applies nothing, so the vendor sends the event again. The adapter's README documents it.

### Older clients

These are additive in protocol version 1, with one exception that older clients show:

- **A 0.8 client** drops a `handoff` event with a new state, and an `error` event or answer with the code `live_chat`, as unknown values. It refuses a whole history page that has a new state on any answer, and then shows the chat without its history, and refuses `POST /handoff`'s and `POST /forms`'s answers with one, as a failed request. It reads a person's message as an answer, without `author`, `name` and `avatar`, and drops `notices`.
- **Today's client on a 0.8 server** reads its turns and history as before: the server never sends the new states.
- **A 0.9 client** skips `handoff.offer` as an unknown event, drops `message` and `link` from the `handoff` event, the history and the answers of `POST /handoff` and `POST /live`, and drops the history's top-level `handoff`. It keeps the rest of each value, and ignores `handoffUnavailable` in the public configuration. It sends no `locale` in `POST /handoff`, and the server then uses the bot's own language. It reads the offer after a missed chat as an answer with a handoff and a form, without the words, but only after a reload, since it doesn't read the history after `missed`.
- **Older clients** drop each history message's `at` ([ADR-0058](adr/0058-message-times.md)), in `POST /history` and `POST /live`, and keep the rest of the message.
- **Clients from before 0.10** ignore `liveJoin` in the public configuration. They don't look for a person who joined though nobody asked: they learn of them with the visitor's next message (`409 live_chat`) or a reload, which shows the line. The sentence that the team can read the chat and join it comes in the server's `disclosure.text`, so they show it too.

Clients from 0.9 accept the live chat's states and fields.

## Forms

A bot can show a small form in the chat, defined in the server's code with `defineForm`: a lead's contact details, a callback number, a handoff's reply address ([ADR-0031](adr/0031-forms-and-leads.md)). The model picks a form by name through the reserved tool `show_form` and never defines fields or fills in values; the visitor types every value.

### The description, in the configuration

The bot's public configuration (`GET /config/<bot>` and the chat document) carries `forms`, absent for a bot without them: one to ten forms with distinct names, in the visitor's language. A language switch refetches the configuration, so an open form changes language with the rest of the chat. Nothing for the model (a form's `description`, `toModel` and `model`) is in it.

```json
{
  "forms": [
    {
      "name": "contact",
      "title": "Get an offer",
      "fields": [
        { "name": "name", "type": "text", "label": "Name", "required": true, "maxLength": 80 },
        { "name": "email", "type": "email", "label": "Email", "required": true, "placeholder": "you@example.com" },
        { "name": "topic", "type": "select", "label": "Topic", "required": false,
          "options": [{ "value": "pricing", "label": "Pricing" }, { "value": "demo", "label": "A demo" }] },
        { "name": "consent", "type": "consent", "label": "I agree to be contacted about my request.", "required": true }
      ],
      "submit": "Send",
      "done": "Thanks! We'll be in touch."
    }
  ]
}
```

- **A form:** `name` (`[a-z0-9_]`, 1 to 32 characters), `title`, `fields`, and optionally `submit` (the button) and `done` (shown in place of the form once it is sent). Without them, the chat shows its own `form.submit` and `form.done` texts.
- **A field:** `name` (a letter, then letters, digits, `_` or `-`, at most 64 characters, distinct in its form), `type`, `label` and `required`. One to eight per form.
- **Types:** `text` (at most 200 characters), `email` (254), `phone` (20), `textarea` (2,000), `select` and `consent` (a checkbox; `required` means it must be ticked). The four text types may have a `placeholder` and a lower `maxLength`. A `select` always has `options`: two to ten `{ "value", "label" }` with distinct values. Keys that don't belong to a field's type are ignored; an unknown type makes the whole list invalid.
- **Lengths** count characters (Unicode code points, so an emoji is one, as `[...text].length` counts them), for the texts here and for `maxLength`: titles, labels, placeholders, option labels and `submit` 1 to 120, `done` 1 to 300, option values 1 to 200.
- **Plain text.** Render every text as text, never as Markdown or HTML. A `consent` field links the bot's `privacyUrl` when the disclosure has one.

### The `form` event

`{ "messageId", "callId", "name", "handle", "purpose" }` tells the chat to show a form under that answer. The events of a step come once its calls are done, in call order, like `tool.ui`. `callId` is opaque, `name` picks the description, `handle` is what `POST /forms` takes (encrypted, bound to the bot and the visitor, valid for 24 hours), and `purpose` picks the texts around it: `lead` (the model showed it), `handoff` (a handoff's contact details) or `message` (a handoff while nobody is available). A form stays open under its answer, even after the visitor writes more, until it is sent or its handle expires.

```text
event: form
data: {"type":"form","messageId":"msg_1","callId":"call_2","name":"contact","handle":"eyJhbGciOiJkaXIi…","purpose":"lead"}
```

After a reload, `POST /history` returns them as `forms: [{ "callId", "name", "purpose", "state", "handle"? }]` on their answer, one to ten with distinct `callId`s. `state` is `open`, `sent` or `expired`; an open form has a fresh `handle`.

### Sending a form

`POST /forms` takes `{ "botId", "resumeToken", "form", "values" }` with the `Bearer` token: `form` is the handle, and `values` an object by field name, with a string for each field and `true` or `false` for a `consent`. At most eight values, each string at most 8,192 characters; the form's own limits are checked after that and answer with field errors. Nothing in the body names the form or the conversation: the handle does.

```json
{
  "botId": "support",
  "resumeToken": "eyJhbGciOiJkaXIi…",
  "form": "eyJhbGciOiJkaXIi…",
  "values": { "name": "Anna", "email": "anna@example.com", "topic": "demo", "consent": true }
}
```

- **Sent:** `200` with `{ "state": "sent" }`. A handoff's form adds the handoff's final state, `{ "state": "sent", "handoff": "sent" }`. Show `done`, or the handoff's state, in place of the form. A submission runs no model turn; the model learns the form was sent with the next message. For a bot that asks for consent, it adds `resumeToken` when it stored the note of the visitor's consent first ([Consent](#consent)).
- **Refused fields:** `400` with `invalid_input` and `fields`, one error key per refused field. It never echoes a value. The keys are `error.form.required`, `error.form.email`, `error.form.phone`, `error.form.tooLong`, `error.form.option` and `error.form.invalid` (a value of the wrong type, or with control or invisible characters); a later version may add others of the form `error.form.<name>`, which a client shows as a generic error for the field.

  ```json
  {
    "error": {
      "code": "invalid_input",
      "message": "Some fields are not valid.",
      "fields": { "email": "error.form.email", "consent": "error.form.required" }
    }
  }
  ```

- **Already sent:** `409` with `invalid_input` and the key `error.form.sent`.
- **Not this visitor's:** `404` with `not_found` for a handle of another visitor or bot, or a forged one.
- **Too many:** `429` with `rate_limited`, over the bot's form limits: by default 5 submissions a minute or 20 a day per visitor, and the same per IP.

Older clients ignore the event and the history field and never call the endpoint, so forms are additive in protocol version 1.

## Approving a call

A tool can wait for the visitor's approval before it runs ([ADR-0038](adr/0038-tools.md), decision 4; how to define one: [Tools](tools.md#approving-a-call)). The model's call is stored without running, and the answer ends with a card.

### The `tool.approval` event

`{ "messageId", "callId", "name", "summary", "handle" }`: show `summary` under the answer with Approve and Decline. `callId` is opaque, `name` is the tool's name, `summary` is plain text of 1 to 200 characters on one line (no control or format characters), written by the tool's code from the call's arguments; show it as text, never as Markdown. `handle` is encrypted, bound to the bot, the visitor or signed-in user, the conversation, the call and a SHA-256 of the call's stored arguments, and valid for 10 minutes. At most one per answer, after the step's other `tool.status`, `tool.ui` and `form` events; `message.end` follows. The arguments themselves never reach the client.

```
event: tool.approval
data: {"type":"tool.approval","messageId":"msg_1","callId":"call_3","name":"book_demo","summary":"Book a demo on Tuesday at 10:00 for ana@example.com","handle":"eyJhbGciOiJkaXIi…"}
```

### Answering it

`POST /messages` with `approval: { "handle", "approve" }`, an empty `text`, no `attachments` and the conversation's `resumeToken`:

```json
{ "botId": "support", "text": "", "resumeToken": "eyJhbGciOiJkaXIi…", "approval": { "handle": "eyJhbGciOiJkaXIi…", "approve": true } }
```

It is a turn like a message: the same limits, budgets and event stream, with no `conversation.created` and no visitor message of its own. The server reads the call's arguments from the stored conversation, checks them against the handle's hash, and answers the call: the tool's output when approved, `{"status":"declined"}` when not. Then the model writes a new answer, with its own `message.start`; any `tool.ui` or `replies` of the approved call come with it.

- **Too many:** answers count against the history's rate limit before the conversation is read, then against the message limits like any turn.
- **Not this card:** `404` with `not_found` for a forged, expired or foreign handle, one for another conversation, or one whose stored call no longer matches. Show the card as expired.
- **Already answered:** `409` with `invalid_input` and the key `error.approvalAnswered`, for a handle used before, one whose call has an output, or a second answer while the first runs.
- **Refused body:** `400` with `invalid_input` for an answer with text, attachments or no `resumeToken`.

A card the visitor doesn't answer, because they write a message instead or its 10 minutes pass, is answered `{"status":"not_approved"}` before the next message; a client marks it expired once that message's answer starts. A second approval call in the same answer gets `{"status":"one_at_a_time"}` and no card, and a call whose card couldn't be issued gets `{"status":"approval_unavailable"}`. A bot with an approval tool takes one turn at a time per conversation: a second one while a turn runs answers `rate_limited`.

### In the history

`POST /history` returns the card on the answer that asked, as `approval: { "callId", "name", "summary", "state", "handle"? }`, rebuilt from the stored call: the summary is written again from the stored arguments, and `state` is `pending`, `approved` (the tool ran, whatever it returned), `declined` or `expired`. A `pending` card has a fresh `handle` for the rest of its 10 minutes; once they are over, it comes back `expired` without one. An answer without text before the call gets an answer with empty `text` to carry the card. The answer to the card follows as a message of its own.

Older clients ignore the event and the history field, and never send `approval`, so approving a call is additive in protocol version 1.

## Identity

`POST /session` takes an optional `identityToken`: the JWT from `askdare('identify')`, or `null` to sign out. Without it, a renewal keeps the identity the previous access token had. Widgets send the page's latest token with every session request. The answer adds `identified` (boolean), `identityKey` (an HMAC that tells users apart without revealing them; widgets keep one conversation handle per key), `resumeToken` when signing in adopted an anonymous conversation or a session withdrew consent ([Consent](#consent)), and `identityProblem` when a token was refused. A signed-in access token expires with the identity token. Identities travel inside the encrypted access token; clients never see the claims ([ADR-0009](adr/0009-visitor-identity.md)).

## Consent

A bot with `consent` in `defineBot` asks for the visitor's consent before the chat, and the server enforces it ([Consent before the chat](consent.md), [ADR-0050](adr/0050-consent-settings.md)). Other bots send and take none of this.

- **The configuration** carries `consent: { "when", "text", "privacyUrl"? }`. `when` is `first-message`. `text` is the hash of the question in the configuration's language: the texts `consent.title`, `consent.text` (with the controller filled in), `consent.accept` and `consent.decline`, the controller and the privacy link. `privacyUrl` is the link to show under the question.
- **`POST /session`** takes `locale`, the chat's language, and `consent`: `{ "text" }` with the hash of the question the chat showed, to agree, or `null` to withdraw. A `text` that isn't the hash of the bot's current text in that language gives nothing. The answer adds `consent: { "state", "text" }`: `state` is `given` when the new access token may send, else `needed`, and `text` is the current hash in the session's language. A hash that differs from the chat's says its configuration is older than the bot's text.
- **With `consent: null`,** the new access token carries no acceptance, and a request with a resumable `resumeToken` gets a new one without it.
- **Refused until the visitor agreed:** `POST /messages`, `/attachments`, `/transcriptions`, `/forms`, `/handoff` and `/feedback` answer `403` with `consent_required`, before any limit. For a bot with live chat, `POST /messages` answers `live_chat` first while a person is asked or writing.
- **Never refused:** `POST /session`, `/history`, `/resume` and `/live`, `DELETE /conversation`, and an answer to an approval card.
- **Handles:** `message.end` brings a `resumeToken` after every turn, a conversation's first included. `POST /forms` and `POST /handoff` answer with a `resumeToken` when they stored the note of the visitor's consent first. A client keeps each as it keeps a stream's: only while the conversation it was sent for still shows.
- **Older clients.** A 0.9 client drops an `error` with `consent_required` as one it doesn't know, and ignores the new fields, so the additions fit protocol version 1. It can't ask, so a bot with the setting refuses its messages.

## Diagnostics

`POST /doctor` serves `npx @boldare/askdare doctor`. It takes a 2-minute token that the CLI encrypts with `CHAT_SECRET` and answers with a report on each bot: whether the server's key, models, vector store and permissions work. The report format is internal and may change in any release.

## Error codes

These codes are stable and safe to branch on in the UI:

| Code | Meaning |
|---|---|
| `invalid_input` | The request was rejected as malformed or too long |
| `unauthorized` | The access token is missing or invalid |
| `session_expired` | The access token expired; refresh it and retry |
| `not_found` | Unknown bot or conversation (also returned for conversations you don't own) |
| `rate_limited` | Too many requests; wait `retryAfterMs` |
| `budget_exceeded` | The bot's daily budget is spent |
| `bot_unavailable` | The bot is disabled (kill switch) or misconfigured |
| `content_blocked` | The bot's [guardrails](guardrails.md), or a guardrail of the model provider's account, blocked the message |
| `timeout` | The turn exceeded the server deadline |
| `upstream_error` | OpenAI failed, or a live chat's tool refused the visitor's message |
| `internal_error` | Unexpected server error |
| `live_chat` | A person from the team is asked or writing: the message goes through `POST /live`, or a live chat that ended takes no more messages there ([Live chat](#live-chat)) |
| `consent_required` | The bot asks for consent before the chat, and the session carries no acceptance the server takes ([Consent](#consent)) |

## Error keys and parameters

Next to `code` and `message`, an `error` event can carry:

| Field | Meaning |
| --- | --- |
| `retryAfterMs` | How long to wait before retrying, in milliseconds |
| `key` | The [text key](texts.md) for this error, such as `error.messageLength`, so a client can show it in the visitor's language |
| `params` | Values for the placeholders in that text, such as `{ "max": 4000 }` |

`message` is the English text. The widget looks `key` up in the bot's texts, overrides included, fills in `params`, and shows `message` when it has no text for the key.

`key` is absent in two cases:

- **Explained in development.** When `NODE_ENV` is `development`, as under `next dev`, a `bot_unavailable` error caused by the setup carries a description for you in `message` instead of a key: a missing or weak secret, a missing `OPENAI_API_KEY`, a key OpenAI rejects, a model the project can't use. The widget shows that description as it is. In production, the server never sends one.
- **Messages for developers.** Some refusals carry only a plain English `message`, such as `Expected an application/json body.`, `Malformed JSON.`, `Request body is too large.` and `Cross-origin requests are not allowed.`

Error responses outside the stream have the same fields, inside `error`, and a refused form adds `fields` ([Sending a form](#sending-a-form)):

```json
{
  "error": {
    "code": "invalid_input",
    "message": "Messages must be between 1 and 4000 characters.",
    "key": "error.messageLength",
    "params": { "max": 4000 }
  }
}
```

## HTTP status codes

| Status | Code | When |
| --- | --- | --- |
| `200` | | Success. For `POST /messages` and `POST /resume`, the stream has started, and later failures arrive as an `error` event |
| `204` | | `DELETE /conversation` succeeded, also when the conversation was already gone |
| `400` | `invalid_input` | The body is not what the endpoint expects (wrong `Content-Type`, malformed JSON, a JSON body over 256 KB), or the message, file or recording is refused, including when it is too large |
| `401` | `unauthorized` | The `Bearer` token is missing or invalid, or the request is cross-site |
| `401` | `session_expired` | The access token expired; renew it with `POST /session` and retry |
| `403` | `consent_required` | The bot asks for consent, and the session carries no acceptance the server takes (`POST /messages`, `/attachments`, `/transcriptions`, `/forms`, `/handoff` and `/feedback`) |
| `404` | `not_found` | An unknown path, bot or asset; a resume token that is invalid or belongs to someone else; a conversation that no longer exists; an answer that can't be resumed; a bot without handoff or without live chat (`POST /live`); a form handle that isn't the visitor's; an approval handle that isn't the visitor's, has expired or no longer matches its call |
| `409` | `invalid_input` | The form was already sent (`POST /forms`, key `error.form.sent`), or the approval card was already answered (`POST /messages`, key `error.approvalAnswered`) |
| `409` | `live_chat` | A person is asked or writing (`POST /messages`), or the live chat has ended (`POST /live` with `text`) |
| `422` | `content_blocked` | The bot's input checks blocked a message to a person (`POST /live` with `text`). A blocked turn ends its stream with an `error` event instead |
| `429` | `rate_limited` | A rate limit was reached, the conversation reached `maxTurns`, or another dictation is still being transcribed |
| `429` | `budget_exceeded` | A daily token or speech budget is spent |
| `500` | `internal_error` | Unexpected server error |
| `502` | `upstream_error` | OpenAI failed or could not be reached, or the note of the visitor's consent could not be stored (`POST /forms`, `POST /handoff`) |
| `503` | `bot_unavailable` | The kill switch (`ASKDARE_DISABLED=true`) is on, a secret or `OPENAI_API_KEY` is missing or invalid, or OpenAI refused the key or the model |
| `504` | `timeout` | OpenAI, or a check of the visitor's message, did not answer in time |

An error response with `retryAfterMs` also has a `Retry-After` header, in whole seconds rounded up. For `budget_exceeded`, it lasts until the next midnight UTC.

| Endpoint | Statuses |
| --- | --- |
| `GET /widget.js` | `200` |
| `GET /embed/<bot>`, `GET /theme/<bot>.css`, `GET /assets/<file>` | `200`, `404` |
| `POST /session` | `200`, `400`, `401`, `404`, `429`, `503` |
| `POST /messages` | `200`, `400`, `401`, `403`, `404`, `409`, `429`, `503` |
| `POST /history` | `200`, `400`, `401`, `404`, `429`, `502`, `503`, `504` |
| `POST /resume` | `200`, `400`, `401`, `404`, `429`, `502`, `503`, `504` |
| `POST /handoff` | `200`, `400`, `401`, `403`, `404`, `429`, `502`, `503` |
| `POST /forms` | `200`, `400`, `401`, `403`, `404`, `409`, `429`, `502`, `503` |
| `POST /feedback` | `204`, `400`, `401`, `403`, `404`, `429`, `503` |
| `POST /live` | `200`, `400`, `401`, `404`, `409`, `422`, `429`, `502`, `503`, `504` |
| `POST /handoff/<name>` | what the channel answers, `400`, `401`, `404`, `429`, `503` |
| `DELETE /conversation` | `204`, `400`, `401`, `404`, `429`, `502`, `503`, `504` |
| `POST /attachments`, `POST /transcriptions` | `200`, `400`, `401`, `403`, `404`, `429`, `502`, `503`, `504` |
| `POST /doctor` | `200`, `401`, `429`, `503` |

Any endpoint can also answer `500`.

## Protocol version

`PROTOCOL_VERSION`, exported from `@boldare/askdare`, is the version of this protocol: `1`. Every event stream (`POST /messages` or `POST /resume` answered with `200`) carries it in the `x-askdare-protocol` response header. Other responses don't have this header.

The widget compares the header with the version it was built with. On a mismatch, it doesn't read the stream and shows `error.updated` ("The assistant was updated. Please reload the page.").

## Client rules

- **Tolerate the unknown.** Ignore unknown event types and unknown fields. Newer servers may add them within the same protocol version.
- **Check the version.** Compare `x-askdare-protocol` with the version the client supports. On a mismatch, show a "please reload" state.
- **Run a watchdog.** If no bytes (events or comments) arrive for 45 s, abort, then [resume the answer](#resuming-an-answer) or re-fetch the conversation history.
- **Resume, don't retry.** A stream that drops mid-answer is resumed with `POST /resume`, never sent again with `POST /messages`, which would start a second turn.
- **Render text safely.** Treat `text.delta` content as untrusted markdown and sanitize it before rendering.

## Versioning

- **Adding** an event type or an optional field is not breaking.
- **Removing or renaming** an event or field, or changing a field's meaning, is breaking. It bumps the protocol version and requires a minor release of `@boldare/askdare` (ADR-0006).
