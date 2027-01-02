# Privacy

This page lists what data the chat handles, where it goes and how long it stays, so you can write your privacy notice. It describes what askdare does; it isn't legal advice. Your instructions, your tools and your hosting can add data of their own.

## At a glance

| Data | Where | How long |
| --- | --- | --- |
| A handle to the current conversation (resume token) | The visitor's browser: `localStorage` of your app's origin, inside the chat's iframe or, for a [chat inside your page](react.md) or one built with [`@boldare/askdare-ai-sdk`](ai-sdk.md) or [`@boldare/askdare-ag-ui`](ag-ui.md), in the page itself | Until the visitor starts a new conversation; it works for at most 30 days |
| Which answers the visitor rated 👍 or 👎 | The same `localStorage`, when ratings are on, in askdare's own chat. A chat built with `@boldare/askdare-ai-sdk` or `@boldare/askdare-ag-ui` stores none | The latest hundred ratings. Never sent anywhere |
| That the visitor dismissed the [greeting next to the launcher](embedding.md#a-greeting-and-an-unread-badge) or opened the chat | `sessionStorage` of your site's origin, only for a bot with a greeting | Until the browser session ends |
| A session token | The chat's memory (the iframe's, or the page's for a chat inside your page, the AI SDK transport or the AG-UI agent), never stored | 15 minutes |
| Messages, answers, page context, tool calls and their results | OpenAI, as a conversation in your project; or your own [conversation store](#with-your-own-conversation-store) | In your own store, until deleted. At OpenAI, [also after that](#what-deleting-does-at-openai) |
| Model responses | OpenAI, unless you use your own conversation store | OpenAI's retention for stored responses |
| Uploaded images and PDFs | OpenAI, as files in your project | 30 days, or until the conversation is deleted |
| Dictations | Sent to OpenAI for transcription | askdare keeps no audio |
| Messages and answers to check, with [`moderation`](guardrails.md#moderation) | Sent to OpenAI's moderation endpoint | OpenAI's retention; askdare keeps no scores |
| A human-check token and what Cloudflare's widget collects, with [`security.humanVerifier`](configuration.md#human-check) | Cloudflare | Cloudflare's retention |
| IP addresses, visitor IDs, conversation IDs | Rate-limit counters, in your server's memory or in Upstash | IP addresses up to 2 days, conversation IDs up to 30 days |
| The events of answers being written: answer text, sources, cards, reply options | The [turn log](#turn-log), in your server's memory or in Upstash, so a visitor whose connection drops can resume the answer | The bot's turn timeout plus one minute after the answer's last event: three minutes by default |
| An HMAC of the visitor or user ID (`safety_identifier`) | Sent with every model request: to OpenAI, or to Anthropic as `metadata.user_id` for bots on Claude | The provider's retention |
| Error reports | Your server log, or your `onError` function | Your hosting's log retention |
| Turn reports: token counts, timings, tool names, pseudonyms | Your `onUsage` function, if you set one | Wherever you keep them |
| Ratings of answers and the comments visitors write | Your `onFeedback` function, if you set one | Wherever you keep them |
| Transcripts: each message (after `onInput`) and the answer the visitor saw | Your [`onTranscript`](#transcripts) function, if you set one | Wherever you keep them |
| Requests for a person: reason, contact details from the form, and a summary or the messages only if you turn that on | Your [`onHandoff`](#handoffs-and-leads) function, and where it sends them (your webhook's receiver, your mail provider, HubSpot with `@boldare/askdare-hubspot` or Zendesk with `@boldare/askdare-zendesk`) | Wherever you keep them; askdare keeps none |
| Values visitors type into forms | Your [`onLead`](#handoffs-and-leads) function | Wherever you keep them; askdare keeps none |
| Usage records, ratings with comments and, if you turn them on, transcripts. With `admin.console.live`, the list of live chats, with colleagues' names | Your [admin store](#admin-store), with `admin.store` | `admin.retentionDays` (30 by default) once you sweep, or until the conversation is deleted |
| Chat events: counts, durations, outcomes, ratings (no text) | Your page's `askdare('on')` or `onEvent` listeners ([Chat events](events.md)), if you add any | Wherever your analytics keeps them |

## In the visitor's browser

The script on your site (`widget.js`) adds the chat button and an iframe. It sets no cookies, and stores nothing on your site except one flag for the greeting ([On your site](#on-your-site)). The chat itself runs inside the iframe, on your app's origin:

- Its Content Security Policy lets it load scripts, styles, fonts and images only from your app, and talk only to your app. Images in answers are never loaded; the chat shows their alt text.
- The iframe is loaded with `referrerpolicy="strict-origin"`, so your app learns which site embeds the chat, but not which page.

### What it stores

After the visitor's first message, the chat writes an entry to `localStorage` for your app's origin: in the iframe's storage for the widget, in your page's own storage for a [chat inside your page](react.md) and for a chat built with [`@boldare/askdare-ai-sdk`](ai-sdk.md) or [`@boldare/askdare-ag-ui`](ag-ui.md), which write the same conversation entry. Nothing is written before that. In askdare's own chat, a second entry follows if the visitor rates an answer. The AI SDK transport and the AG-UI agent write no ratings entry: an app that shows ratings again after a reload keeps them itself.

**The conversation**

| | |
| --- | --- |
| Key | `askdare:<bot id>:resume` for an anonymous visitor; `askdare:<bot id>:resume:<key>` for a [signed-in visitor](identity.md), where `<key>` is 32 hexadecimal characters derived from the bot and user ID with `IDENTITY_SECRET`. It reveals nothing about the user |
| Value | An encrypted token with the visitor ID and a reference to the conversation. The browser can't read it |
| Purpose | To show and continue the conversation after a reload |
| Lifetime | It works for 30 days after the last answer in the conversation: each answer renews it. It is removed when the visitor starts a new conversation, and when the server says the conversation is gone or the token expired |

**Ratings**, only when your route has `onFeedback` or an [admin store](#admin-store) and the bot hasn't turned them off with `widget.feedback: false`:

| | |
| --- | --- |
| Key | `askdare:<bot id>:ratings` |
| Value | Which answers this browser rated 👍 or 👎, by a pseudonym of each answer (an HMAC, not the OpenAI ID). No comments, no text, nothing about the visitor |
| Purpose | To show the visitor's ratings again after a reload |
| Lifetime | The latest hundred ratings are kept; taking a rating back removes it. This entry isn't sent to the server. The server keeps ratings only in an admin store, if you set one |

Everything else stays in memory and disappears with the page: the session token, which lasts 15 minutes, and a signed-in visitor's identity. A bot with [`consent`](consent.md) stores nothing more: the visitor's acceptance travels sealed in the session token and in the conversation entry above. The chat's language, set with `askdare('configure', { locale })` or `data-follow-lang`, isn't stored either: the page sets it again on every load ([Texts](texts.md)).

The chat sets no cookies. Browsers may partition or block storage in iframes from other sites; then the conversation doesn't survive a reload, and the chat still works. There is no setting to turn the conversation entry off; ratings go with `onFeedback`.

### On your site

Only for a bot with a [greeting next to the launcher](embedding.md#a-greeting-and-an-unread-badge) (`widget.launcherGreeting`, off by default), the script writes one `sessionStorage` entry on your site's origin, when the visitor dismisses the greeting or opens the chat. Nothing is written when the greeting only shows.

| | |
| --- | --- |
| Key | `askdare:<bot id>:greeted` |
| Value | `1` |
| Purpose | Not to show the greeting again to a visitor who dismissed it or opened the chat |
| Lifetime | Until the browser session ends |

`data-greeting="off"` on the script tag turns the greeting off, and with it the entry, on any page; a site that asks for consent first can keep it until it has it.

**A chat inside your page** has no iframe of its own: its entries sit in your page's `localStorage` beside your own, and scripts on the page can read them, the session token and the conversation. The widget's iframe keeps those from the page. See [the React guide](react.md) for when to keep the widget. A chat built with `@boldare/askdare-ai-sdk` or `@boldare/askdare-ag-ui` is the same: the transport or the agent keeps its conversation entry in your page's `localStorage`, with the same exposure ([AI SDK UI](ai-sdk.md#same-origin-only), [AG-UI](ag-ui.md#same-origin-only)).

### Consent banners

Whether these entries need the visitor's consent under the rules that apply to you, such as the ePrivacy Directive in the EU, is for you and your legal advisers to decide. These facts are often relevant:

- The conversation entry is written only after the visitor sends a message, and only to continue that conversation. The ratings entry is written only when the visitor rates an answer, and only to show that rating again.
- It isn't used for tracking, analytics or advertising, and it isn't shared with other sites.
- It contains no readable personal data, and it stops working after 30 days at most.

## On your server

askdare needs no database. Your app keeps rate-limit counters, and the answers being written for a few minutes in the [turn log](#turn-log).

### IP addresses

- The client IP is used for rate limits and budgets only, never to identify anyone.
- It isn't hashed. IPv4 addresses are kept whole; IPv6 addresses are cut to their /64 network. They are part of counter names, such as `ask:ti:<bot id>:<ip>:<date>`.
- The counters live in the server's memory by default, in your Upstash database with `@boldare/askdare-upstash`, or in your own [store](custom-store.md).
- Each counter lasts as long as its window: from a minute up to 2 days for the daily budgets. Upstash deletes a counter when its window ends. The memory store drops expired counters within a minute, and everything when the process restarts.

### Visitor IDs

The server gives every new visitor a random ID: `v_` followed by 32 hexadecimal characters. It never comes from the browser, and it identifies a chat in one browser, not a person. It travels inside the encrypted tokens, names some rate-limit counters, and is stored with the conversation at OpenAI.

### Logs

- askdare never logs message contents, and cuts API keys down to their prefix.
- It logs one line per server error: the error code, an explanation of setup problems, and the underlying error, such as OpenAI's status, error code and request ID. It also logs the ID of an uploaded file it couldn't delete.
- Errors thrown by your own tools are logged as they are. Keep personal data out of their messages.
- With `onError` in `createChatHandler`, the same reports go to your function, for example to Sentry, instead of the log.
- With `onUsage`, every turn's report goes to your function: token counts, timings, tool names and outcomes, and pseudonyms (HMACs) of the conversation and the visitor or user. It holds no message text. See [Observability](observability.md).
- With `onFeedback`, visitors can rate answers, and each rating goes to your function with the comment the visitor wrote, the OpenAI conversation and answer IDs, a pseudonym of the visitor, and the signed-in user if there is one. askdare keeps none of it. A comment is free text the visitor typed, so treat it like a message: mention it in your notice and keep it no longer than you need. The visitor's browser also remembers which answers they rated 👍 or 👎 (not the comments), next to the conversation in its storage (see [What it stores](#what-it-stores)). See [Answer ratings](feedback.md).
- With `onTranscript`, every finished turn goes to your function with what the visitor sent and the answer they saw. See [Transcripts](#transcripts).
- With `onHandoff` and `onLead`, requests for a person and form values go to your functions. askdare logs neither, and reports their failures by the error's class name only. See [Handoffs and leads](#handoffs-and-leads).
- Your hosting provider may log every request, IP addresses included, according to its own settings.

### Transcripts

`onTranscript` in `createChatHandler` is off unless you set it. It is the only hook that receives message content ([ADR-0016](adr/0016-admin.md)), so with it, conversations reach a place you run, next to the conversation store.

- **What it receives:** after each turn whose answer finished, the visitor's message after your `onInput` hook (a redacted message arrives redacted), the number of attached files (not their names or contents), and the answer the visitor saw after output checks (the replacement of a replaced answer, nothing of a withheld one), with its sources. With it come the bot ID, a pseudonym of the visitor or user, the signed-in user if there is one, and the raw conversation and answer IDs. Never the instructions, page context, tool calls or their results.
- **When:** after the answer has streamed, so it never delays the chat. Not for messages your checks blocked, or turns that failed before their answer finished.
- **When it throws:** the chat carries on, and `onError` receives `internal_error` with the name of the error's class only. askdare never logs the transcript or the hook's error message, since a failed database write can quote the values it was given. That turn's transcript is lost.
- **askdare keeps none of it.** Where you store transcripts, for how long and who reads them is your decision, and your privacy notice must cover it. A visitor who starts a new conversation deletes it from the conversation store, but askdare calls no hook then, so a stored transcript stays until you delete it: set a retention period, and keep transcripts by conversation and visitor so you can find, export or delete one person's on request.
- **Transcripts in an admin store** (`admin.transcripts: true`) are the exception: askdare keeps them there itself, and deletes them with their conversation. See [Admin store](#admin-store).

### Handoffs and leads

A bot with [handoff](handoff.md) sends each request for a person to your `onHandoff`, and a bot with [forms](forms.md) sends what visitors type into them to your `onLead`. Both are off unless you turn them on.

- **What `onHandoff` receives:** the reason (one of five fixed values), the bot, the language, who asked (the visitor or the model), a pseudonym of the visitor, the signed-in user if there is one, the conversation's ID in your store, and the contact details the visitor typed into the handoff's form (or the signed-in user's email). Message content only as the bot's `content` option allows: nothing by default, the model's short summary with `'summary'`, and also the conversation's visible messages, at most 50, with `'transcript'`.
- **Where it goes next:** wherever your transport sends it. `webhookHandoff()` posts it to your URL. `emailHandoff()` gives a plain-text email to your mail provider, for the inboxes you name. `hubspotHandoff()`, from `@boldare/askdare-hubspot`, creates a HubSpot ticket with the same content as plain text, and finds or creates a contact by the visitor's email. It writes nothing to the contact but the address, and the `legalBasis` you set when HubSpot requires one for a new contact. Without that option, a visitor new to such an account gets no contact, and the ticket keeps the email in its text. HubSpot shows a bare web address in the ticket as a link, and by default it creates a company from the email's domain for a new contact. All of it stays in your HubSpot account under its retention. `zendeskHandoff()` from `@boldare/askdare-zendesk` sends Zendesk the requester's name and email and a private note with the report's fields and the content the bot allows, kept under your Zendesk account's retention. Name the receiver, the mail provider, HubSpot or Zendesk in your notice.
- **What `onLead` receives:** every value of the sent form, validated, with the form's name, the bot, the language, a pseudonym of the visitor, the signed-in user if there is one, and the conversation's ID. Where it goes is your code's decision: a CRM, a database, an inbox.
- **What the model sees:** that a form was sent, and the values of fields you marked `toModel`, which are then stored in the conversation like a message. The form's other values, and the contact details of a handoff, never reach the model or the conversation. The model's `handoff` call, with its reason and summary, is stored in the conversation like any tool call.
- **What askdare keeps:** none of the requests or values. The conversation gets a short fixed note per handoff and per sent form, without the visitor's content. It is deleted with the conversation. With [`handoff.unavailable`](handoff.md#while-nobody-is-available), the note of a handoff that found nobody available, and the model's `handoff` result, also hold your `message` and `link`. They are stored in the conversation, sent to the model provider with it, and deleted with it. Don't put personal data in them. With [`afterMissed`](handoff.md#after-a-live-chat-nobody-joined), the same words are stored after a live chat nobody joined, beside a line with that chat's handoff ID, its reason and its trigger. The limits count handoffs and forms per visitor and per IP address, like every [rate limit](#ip-addresses). An [admin store](#admin-store) counts leads and handoffs per bot and day, without values.
- **When delivery fails,** `onError` receives the error's class name, never its message. The visitor is told, or their message is saved through `onLead`.

### Consent records

A bot with [`consent`](consent.md) and `record`, its default, records each acceptance once per conversation.

- **In the conversation:** a fixed developer note with the text's version, the time, the language and a hash of the text shown. Never a name, an address or content. It is stored where the conversation is, at the model provider or in your own store, sent to the model provider with the conversation, and deleted with it.
- **In the reports:** `onTranscript`, `onLead` and `onHandoff` get the same facts as `consent`, so wherever you keep those reports, you keep the acceptance with them.
- **In the browser:** nothing new ([What it stores](#what-it-stores)).

### Live chat

A bot with [`handoff.live`](handoff.md#live-chat) hands the chat itself to a person in your team's tool, such as Slack, or in the admin console. With `handoff.live.join`, a colleague may also join a visitor's conversation from its review in the admin console, though the visitor never asked for a person.

- **What the live channel receives:** the same report as `onHandoff`, a sealed reference to the conversation (encrypted with `CHAT_SECRET`, so the conversation's ID never reaches the vendor in clear), every message the visitor writes while the chat is waiting or live, and why it ended. With `handoff.live.wholeConversation`, it also receives the conversation's earlier messages (below). It stays in that tool under its retention: name it in your notice. The adapter's README lists what it sends.
- **With `@boldare/askdare-slack`:** Slack receives each request as a message in your channel (the report's fields, the contact details and the content the bot allows, but not the conversation's ID), the encrypted reference in that message's metadata, which any member of the workspace can read, every message the visitor writes during the chat, and a closing sentence. A bot without live chat sends the same request, one-way. The add-on reads back from Slack the request message once per thread, and with `names` or `avatars`, each person's profile names and the address of their picture. With `avatars: true` and a bot with `names`, the visitor's browser loads each person's picture from Slack's servers (`*.slack-edge.com`), which then see the visitor's IP address; it is off by default. All of it stays in your workspace under its retention settings; Slack's own notice covers how Slack processes it. `slackAvailability` reads the chosen people's presence, and with `doNotDisturb` their notification schedule, keeps them in memory for `cacheSeconds`, sends Slack only their member IDs and logs none of it.
- **With `handoff.live.wholeConversation`:** more personal data goes to the live channel. When a chat opens, the conversation's earlier messages follow the request in its thread: the visitor's, the bot's and those of the team from an earlier live chat, within the bot's limits and only with `content: 'transcript'` ([The whole conversation](handoff.md#the-whole-conversation)). In Slack they stay in your workspace under its retention. **Deleting the conversation in askdare doesn't delete them from Slack**, nor the request or the live messages already there: remove them in Slack, or let its retention do it.
- **With `admin.console.live`** ([In the admin console](handoff.md#in-the-admin-console)): the chat's messages stay in your conversation store and go to no other company. The notice, `notify` or `onHandoff`, gets the report with `live.url`, and sends it where it sends requests. Browser notifications in the console show "A visitor is waiting" and the bot's ID only. With a bot answered in both places, Slack also gets the console's replies, with the colleague's name for a bot with `names`. The list of live chats is kept in your [admin store](#admin-store).
- **Colleagues' names:** the console reads a colleague's name from the identity token your app signs. Colleagues see each other's names in the console. The visitor sees the name only for a bot with `handoff.live.names`, and otherwise "Team". `onAction` gets the identity token's `sub`, the bot, the conversation's ID and the time of each action, never what was written.
- **What the conversation keeps:** the person's messages and the visitor's, each after a note with its time; with `names: true`, the person's display name (plain text, at most 64 characters) and, if the channel sends one, the `https:` address of their picture; and a note for each state, with the time and the channel's target, such as a Slack channel and thread. For a bot with [`afterMissed`](handoff.md#after-a-live-chat-nobody-joined), the `waiting` note also holds the request's facts: its handoff ID, language, reason and trigger, and whether it carried an email, never the email itself. They live wherever the conversation does, are read by the model after the chat, and are deleted with it.
- **What the visitor is told:** the chat shows that a person from your team reads and writes in it while it is waiting or live: a line in the conversation when they asked, when a person joined and when the chat ended, and the notice under the message field says a person writes in place of the AI notice. For a bot with `handoff.live.join`, the AI notice also says, before the visitor writes, "People from our team can read this chat and join it." (`handoff.joinNotice`, [AI disclosure](#ai-disclosure)). With `join: { notice: false }` it doesn't, so say it in your own words, and `askdare doctor` warns.
- **What askdare logs:** nothing of the messages, names, references or targets. A channel's failure reaches `onError` by the error's class name only.
- **Limits** count the visitor's live messages per visitor and per IP address, like every [rate limit](#ip-addresses), and inbound events by the vendor's event ID for 10 minutes.

### Admin store

With `admin.store` in `createChatHandler` ([Admin console](admin.md)), askdare keeps records of its own, in the database you choose: Postgres with `postgresAdminStore()`, Upstash with `upstashAdminStore()`. Without it, none of this exists.

- **What it holds:** for every turn, counters without text (bot, model, tokens, duration, outcome, tool names, number of sources); every rating with the comment the visitor wrote; with `admin.transcripts: true`, each turn's message after `onInput` and the answer the visitor saw; and daily totals per bot, model and day, which hold no conversation, visitor or text. Leads and handoffs are only counted in those totals.
- **Keyed by:** the conversation's ID in your conversation store and the visitor's pseudonym, the same HMAC `onUsage` reports. Never a raw visitor ID or IP address. Upstash key names hold a hash of the conversation ID, never the ID.
- **How long:** records for `admin.retentionDays` (30 by default, at most 400), daily totals for 400 days, deleted when your app calls `sweep()` on a schedule. A visitor who starts a new conversation deletes its records with it; so does a sweep of idle conversations, and an `owner` who deletes the conversation in the console. Daily totals stay.
- **Who reads it:** whoever signs in to the console with `ADMIN_SECRET`, or as an allowed identity with the `reviewer` role or above, for the bots in their scope ([Roles](admin.md#roles)); a `viewer` sees daily totals only. The browser gets sealed references, never conversation IDs, and every text is shown as text.
- **Live chat settings,** with `admin.console.live.settings`: each bot's values saved in the console, with the name of the colleague who changed each field last and when. No visitor's data. Retention and sweeps don't delete them: the colleague's name and the time on a field change when someone saves it again.
- **Live chats,** with `admin.console.live`, which needs the admin store, so the store then records turns and ratings too. Per chat on the console's list: the bot, the conversation's ID, the target, the state, two times and the name of the colleague who answers. No text and no visitor's name. An entry goes when the chat ends, when the conversation is deleted, or by the sweep after `retentionDays`. A missed chat stays until someone marks it done. Who takes chats is a pseudonym of a console session, its bots and an end time, for at most three minutes. A deleted conversation, or a chat that leaves the list, leaves a mark for an hour, which holds a hash, never the ID.
- **On askdare's demo site** (askdare's own website), the console, when its maintainers turn it on, runs with `admin.transcripts: true`: what you type into the demo chats and the answers you get are kept in its admin store for 30 days, deleted by a daily sweep, and read only by the site's maintainers. Don't type personal data into the demo.

### Turn log

While an answer streams, its events are also written to a turn log, so a visitor whose connection drops (a tunnel, a network switch) can resume the answer where it stopped ([ADR-0027](adr/0027-stream-resume.md)).

- **What it holds:** the events the visitor's chat receives for one answer: the answer's text as it was sent, its sources, the tools' cards and status, the reply options, the answer's rating handle and the conversation's encrypted resume token. Never the visitor's message, the instructions, page context, tool arguments or results. With output checks, an answer is written only once it passed them, as the visitor sees it.
- **Under what key:** an HMAC of the bot, the conversation and the answer's ID, with a key derived from `CHAT_SECRET`. The log holds no conversation IDs, visitor IDs or IP addresses.
- **How long:** each answer's events are kept for the bot's turn timeout (`limits.turnTimeoutMs`, two minutes by default) plus one minute, counted again from every batch written, so for at most three minutes after the answer's last event by default. Then they are gone: the finished answer is in the conversation.
- **Where:** in the server's memory by default (`memoryTurnLog()`), which forgets everything when the process restarts. With `resume: { log: upstashTurnLog() }`, in your Upstash database, where each answer is a Redis stream that expires on its own.
- **Who can read it:** only through `POST /resume`, by the visitor or signed-in user who owns the conversation, with its resume token.
- askdare logs nothing about what the turn log holds. A failure is logged by the error's class name only.

### `safety_identifier`

Every model request carries a `safety_identifier`, so OpenAI can trace abuse to one end user instead of to your whole project. A bot on Claude through `@boldare/askdare-anthropic` sends Anthropic the same value as `metadata.user_id`.

- For an anonymous visitor, it is an HMAC of the random visitor ID.
- For a signed-in visitor, it is an HMAC of `user:` followed by your user ID, so it is the same on every device.

The HMAC key is derived from `CHAT_SECRET`, so knowing a user ID isn't enough to compute it. It is still a pseudonym, not anonymous data: with the secret, the link to a user can be restored. It changes when `CHAT_SECRET` rotates, even with `CHAT_SECRET_PREVIOUS` ([Rotating secrets](#rotating-secrets)).

## At OpenAI

Everything below lives in the OpenAI project whose key the app uses. Name OpenAI in your privacy notice.

### What each message sends

- Your instructions for that request, with whatever you put in them, such as a signed-in user's name.
- The visitor's message, and the page context from `askdare('configure')` if the bot has `pageContext: true`.
- Attached files, by reference.
- Your tools' definitions and, when the model calls them, their results. With [web search](#web-search), the `web_search` tool's settings. With `widget.replies: 'suggest'`, also the definition of the built-in `suggest_replies` tool; with [handoff](handoff.md), the `handoff` tool; with [forms](forms.md), the `show_form` tool, with each form's name and `description`. None holds personal data.
- After a form was sent, a fixed note, and the values of fields you marked `toModel`.
- The `safety_identifier`, and `prompt_cache_key: "askdare:<bot id>"`, which holds no personal data.

### Moderation

Only for a bot with [`moderation`](guardrails.md#moderation): askdare sends the text it checks to OpenAI's moderation endpoint (`POST /v1/moderations`), as a separate request. It uses the bot's OpenAI key, or the key of `services.moderation` when that is set ([Voice and moderation from OpenAI](providers.md#voice-and-moderation-from-openai)).

- With `check: 'input'` (the default), that is each visitor message, after your `onInput` hook, what a visitor typed into a form's `toModel` fields, and the page context for bots with `pageContext: true`. With `'output'`, each complete answer; with `'both'`, both.
- Attached files aren't sent to moderation.
- askdare keeps no scores. When moderation blocks a message, the report to `onError` names the categories, never the text.
- For bots that check answers, askdare also adds a short fixed note without content to the conversation after each check (`[askdare:allowed]`, `[askdare:withheld]` or `[askdare:replaced]`), and a replacement text from `onOutput` as an answer. A withheld answer stays in the conversation until it is deleted. See [Guardrails](guardrails.md#what-is-stored-and-logged).
- On [OpenRouter](providers.md#when-something-fails), a message that a guardrail of your account blocked stays in the conversation until it is deleted, with a short fixed note without content after it (`[askdare:blocked]`). askdare doesn't send that message to the provider again.
- On a model provider that keeps refusing a conversation while a declined turn stays in it, askdare adds a short fixed note without content after that turn (`[askdare:declined]`), and leaves the turn out of later requests to a model. Two things still go with them: what the visitor sent in a form's `toModel` fields during that turn, and a replacement text from `onOutput`. The turn stays in the conversation until it is deleted, and history still shows the visitor's message.

### Conversations

- Conversations are stored with OpenAI's Conversations API, in your project, with no expiry ([ADR-0003](adr/0003-conversation-state.md)). Each one carries the bot ID and the visitor ID as metadata (`askdare_bot`, `askdare_visitor`).
- A conversation holds the visitor's messages, the page context, the answers, and the tool calls with their results. [Reply options](reply-options.md) the model suggested are stored there as a call of `suggest_replies`; options a tool defines aren't stored on their own, since they are derived again from the stored result. A clicked option is an ordinary visitor message. [Tool cards](react.md#tool-cards) work the same way: what a tool's `ui` picks from its result is sent to the visitor's browser and shown, and is derived again from the stored result after a reload, so pick only what the visitor may see. The instructions are sent with each request rather than stored in the conversation.
- **The visitor can delete it.** "Start a new conversation" asks "Start a new conversation? The current one will be deleted." and then deletes the conversation at OpenAI: nobody can open it or list its messages any more, but [OpenAI keeps the messages themselves](#what-deleting-does-at-openai). For bots with attachments, the files attached in it are deleted too; a file that fails to delete expires on its own.
- **Nothing else deletes it,** unless you set an [admin store](#admin-store). When the browser's handle expires after 30 days, or the visitor clears the browser, the conversation stays in your project. Without an admin store, askdare keeps no list of conversations, and OpenAI's API has no endpoint to list them, so there is no tool to find, export or delete one visitor's conversation. With one and the console, an `owner` finds the conversations of the last `admin.retentionDays` in the [admin console](admin.md#deletion-requests) and deletes one there, with its files. Take this into account in your retention decision ([Going public](going-public.md#6-privacy-and-transparency)).
- **Who can read it:** whoever uses the same browser can continue an anonymous conversation and see its history while the handle works. On a shared computer, that includes the next person, unless the visitor started a new conversation. A conversation started while signed in is shown only to that user ([Signed-in visitors](identity.md)).
- **After a move to your own store** ([Own your data](own-your-data.md#bring-existing-conversations-along)), a copied conversation keeps its owner, so only its visitor or user reads it there. The original stays at OpenAI until `askdare migrate conversations --delete-source` or the `importOnReturn` wrapper deletes it, and its messages then stay as [What deleting does at OpenAI](#what-deleting-does-at-openai) says. Conversations nobody copied stay at OpenAI as they are.

### What deleting does at OpenAI

**Deleting a conversation at OpenAI doesn't erase its messages.** OpenAI's [reference](https://developers.openai.com/api/reference/resources/conversations/methods/delete) says that its items aren't deleted with it. We checked on 2026-12-25:

- The conversation can no longer be opened, and its messages can no longer be listed.
- Someone who has both your project's API key and a message's ID can still read that message. The IDs are random and OpenAI has no endpoint to list them. A visitor's own browser gets the IDs of their own messages with the history, but they open nothing without the key.
- Deleting each message first changes nothing, so askdare can't do more than it does. This holds for a visitor's "Start a new conversation" and for a delete in the [admin console](admin.md#deletion-requests).
- Attached files are erased: they are separate objects, which OpenAI deletes.

**If you must be able to erase what a person wrote,** for example for a request under Article 17 of the GDPR, use [your own conversation store](#with-your-own-conversation-store): there a delete removes the rows, and OpenAI keeps no conversation. A conversation moved there from OpenAI's store is the exception: the messages of its original stay at OpenAI. With OpenAI's store, say in your privacy notice what a delete does, and ask OpenAI how it erases the rest. You can change the chat's question with the text `confirm.newConversation` ([Texts](texts.md)).

### With your own conversation store

A [conversation store](custom-store.md#conversation-store) that keeps the items itself, such as `@boldare/askdare-postgres` or `memoryConversations()`, changes what stays at OpenAI ([ADR-0024](adr/0024-conversation-store.md)):

- **Conversations live in your store,** with the bot ID and the owner (the visitor ID, or a key of the signed-in user). Every message, answer, tool call and result goes there, and so does the model's encrypted reasoning, which only OpenAI can read. You decide how long they stay, and the store can delete idle ones.
- **Nothing of a conversation it created stays at OpenAI.** Each request sends the whole conversation with `store: false`, and OpenAI keeps no conversation and no response. A conversation copied from OpenAI's store is the exception: its original stays there, as described [above](#conversations). What OpenAI keeps is its abuse monitoring logs of the requests, up to 30 days, as for any API request (see its [data controls](https://developers.openai.com/api/docs/guides/your-data)).
- **Files still go to OpenAI**: attached images and PDFs are uploaded and referenced as above, and deleted with the conversation. The knowledge base stays in your OpenAI vector store, unless you move it to [your own index](knowledge-base.md#your-own-index) too.
- **Old conversations are swept** when you call the store's `sweep` from a scheduled job ([Own your data](own-your-data.md#8-sweep-old-conversations)). A sweep calls no hook, so transcripts you keep need a retention of their own.
- Answers are rated by their ID in your store; the rating handle carries it encrypted, as before.
- **Compaction** (`limits.compactAt`, [ADR-0029](adr/0029-compaction-for-item-stores.md)) sends the conversation to OpenAI once more after a turn, also with `store: false`, and stores the summary it returns in your store, with the conversation. The summary is encrypted, only OpenAI can read it, and it is deleted with the conversation like everything else. It may still carry what the conversation held, including an answer your output checks withheld. Nothing stored before it is changed or removed.

### Responses

With the default store, askdare stores each model response (`store: true`), because a conversation needs it. A stored response includes the instructions it was given. OpenAI's [data controls](https://developers.openai.com/api/docs/guides/your-data) list 30 days by default for this stored state of the Responses API, and up to 30 days for abuse monitoring logs. Check that page for the current terms.

### Uploaded files

- Files are uploaded with purpose `user_data` and `expires_after` set to 30 days from the upload. OpenAI deletes them then, or askdare deletes them earlier with their conversation.
- Files that are uploaded but never sent stay until they expire.
- The widget re-encodes images in the browser, which drops EXIF data such as the GPS position. PDFs are uploaded as they are.
- The file name goes to OpenAI too, cleaned of unusual characters.
- Files are never served back to browsers. See [Attachments](attachments.md).

With a [file store](attachments.md#in-your-own-storage) (`createChatHandler({ files })`), none of this happens at OpenAI: files go to your own storage, such as an S3 bucket, and every turn sends their bytes inline in the stateless model request, which OpenAI doesn't keep. They are deleted with their conversation, and by `sweep()` once older than `files.retentionDays` (default 30); name the bucket's host as a processor and that retention in your notice. Objects are named by random IDs, with the cleaned file name in their metadata; turn on the bucket's encryption, keep it private, and add a lifecycle rule with the same age as a backstop.

### Dictations

The recording goes to OpenAI's transcription API and nowhere else, and askdare stores no audio. The transcript lands in the message field; it reaches the conversation only if the visitor sends it. See [Voice input](voice-input.md).

### Web search

Only for a bot with [`webSearch`](knowledge-base.md#web-search-as-a-fallback). Otherwise the bot never searches the web.

- **The visitor's question leaves for a search provider.** The model writes the search queries from the conversation, so they can carry what the visitor typed, including personal data. OpenAI runs the search; name web search in your privacy notice.
- **`onInput` runs first.** Redaction in your `onInput` hook ([Guardrails](guardrails.md)) happens before the model reads the message, so it covers the queries too.
- **The queries stay on the server.** The browser sees that a search ran, never what was searched. askdare logs no queries; with your own conversation store they are stored with the conversation, like the model's other items, and deleted with it.
- **Location.** Results are localised only by the bot's `country`, never by the visitor's location or IP.
- **Regions.** Web search is processed in the United States or Europe; OpenAI's endpoints for Australia, India, Japan and the United Arab Emirates don't offer it.

### Zero Data Retention

OpenAI grants Zero Data Retention only after approval, and its data controls page lists the Conversations API as not eligible, so the default store doesn't work for a ZDR organisation. With your [own conversation store](#with-your-own-conversation-store), turns run statelessly (`store: false`), which ZDR organisations can use, and the conversations stay in a database you choose, in the region you choose. Attached files are still uploaded to OpenAI Files, which isn't eligible, unless you add a [file store](attachments.md#in-your-own-storage).

## At Cloudflare

Only for a bot with a [human check](configuration.md#human-check) (`security.humanVerifier: turnstile(…)`). Otherwise nothing goes to Cloudflare.

- When the chat needs a new session, it loads Cloudflare Turnstile's script from `challenges.cloudflare.com` into the chat's document: the iframe on your app's origin, or your page for a chat inside it. The widget runs in the visitor's browser and sends Cloudflare what it needs to tell a person from a bot, such as the visitor's IP address and signals from the browser. What it collects and how long Cloudflare keeps it is set by [Cloudflare's privacy policy](https://www.cloudflare.com/privacypolicy/).
- The script runs with the chat's access, so it could read what is on screen and the resume token ([Configuration](configuration.md#human-check)).
- Your server sends the token the widget returned to Cloudflare's siteverify endpoint, with your secret key. askdare sends nothing else: no message, no visitor ID.
- The session token then carries the time the visitor passed the check, for 24 hours of renewals. askdare stores nothing else about it.

Name Cloudflare as a processor in your privacy notice when the human check is on, and check whether your consent rules cover its widget.

## AI disclosure

By default, the chat shows under the message field: "You’re chatting with an AI assistant. It can make mistakes." (`disclosure.text`).

```ts
defineBot({
  // …
  widget: {
    disclosure: { privacyUrl: 'https://www.example.com/privacy' }, // or a path such as '/privacy'
  },
});
```

- `privacyUrl` adds a "Privacy policy" link (`disclosure.privacy`). It must be an https URL or a path on your app.
- You can change both texts with `widget.texts` ([Styling](styling.md#1-configuration)).
- For a bot with `handoff.live.join`, the server adds a sentence to `disclosure.text`, after your own words: "People from our team can read this chat and join it." (`handoff.joinNotice`, which `widget.texts` can change too). `join: { notice: false }` leaves it out. A chat that passes its own children to `Disclosure` doesn't show `disclosure.text`, so it must say this itself.
- `disclosure: false` hides the note. Do that only when your page already tells visitors they are talking to an AI.
- With `@boldare/askdare-ai-sdk` or `@boldare/askdare-ag-ui`, your app's components show the note: `config.widget.texts['disclosure.text']` before the first message ([AI SDK UI](ai-sdk.md#the-ai-notice), [AG-UI](ag-ui.md#the-ai-notice)).

The note exists for the transparency duty in Article 50 of the EU AI Act: people should know when they interact with an AI system, unless that is obvious from the context. Who carries the duty, and whether the default note is enough for your site, depends on your role and setup. Check with your legal advisers.

## With OpenRouter

For a bot whose [provider](providers.md) is `openRouter()`, given to `createChatHandler` or returned by its provider function, model requests go to OpenRouter instead of OpenAI, and from there to the company that runs the model.

- **What they get:** the same as under [What each message sends](#what-each-message-sends), with the whole conversation in every request, since it lives in your own store. That includes tool results and passages from your documents, in clear text, and the `safety_identifier`.
- **What they keep:** by default askdare asks for upstream providers with zero data retention that don't train on prompts. This has limits, such as content that safety checks flag: read [Where messages go](providers.md#where-messages-go) before you write your notice.
- **What goes to OpenAI with `services`:** with `services.transcription`, each dictation of a bot with `voice`. With `services.moderation`, the texts that [Moderation](#moderation) lists, for a bot with `moderation`. Both go with the key you give the entry, or with `OPENAI_API_KEY` for `openai()` without `apiKey`. Without `services`, a bot on OpenRouter with `voice` or `moderation` is refused.
- **What stays at OpenAI:** search queries and documents, if you use `openaiEmbedder()`. If the site ran on OpenAI before, earlier attachments stay in OpenAI Files until they expire, at most 30 days after the upload, also when the visitor deletes the conversation.

## With Anthropic

For a bot whose [provider](providers.md#claude-from-anthropic) is `anthropic()` from `@boldare/askdare-anthropic`, given to `createChatHandler` or returned by its provider function, model requests go to Anthropic instead of OpenAI.

- **What it gets:** the same as under [What each message sends](#what-each-message-sends), with the whole conversation in every request, since it lives in your own store. Attached files go inline from your [file store](attachments.md#in-your-own-storage), never to Anthropic's Files API. The visitor's pseudonym goes as `metadata.user_id`, the value OpenAI gets as [`safety_identifier`](#safety_identifier).
- **What it keeps,** as Anthropic's [data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) page read on 2026-12-24: prompts and answers aren't kept by default. "Covered Models" (Fable, Mythos and Opus 5.6) need 30-day retention, unless the organisation qualifies for them with zero data retention (ZDR). Otherwise Anthropic refuses the request. Content that its safety systems flag may be kept for up to 2 years, ZDR included. Check the retention of each bot's model.
- **Where:** there is no EU region. Inference runs `global` by default, or `us`, and data at rest is in the US ([data residency](https://platform.claude.com/docs/en/manage-claude/data-residency), [Keeping chat data in the EU](recipe-eu.md#anthropic-directly)).
- **With `refusalFallback`:** when a model declines, Anthropic may hand the turn to another Claude model, which works under its own data retention.
- **What your store keeps:** Claude's own content beside each answer, its thinking included, as Anthropic returned it. It is deleted with the conversation.
- **What goes to OpenAI with `services`:** with `services.transcription`, each dictation of a bot with `voice`. With `services.moderation`, the texts that [Moderation](#moderation) lists, for a bot with `moderation`. With `openaiEmbedder()`, the search queries and documents of your index. Without `services`, a bot on Claude with `voice` or `moderation` is refused.
- **Its terms:** Anthropic's [data processing addendum](https://www.anthropic.com/legal/data-processing-addendum) is public and part of its commercial terms, and its [sub-processors](https://trust.anthropic.com/subprocessors) are listed.

## With a fallback model

With [`fallback`](providers.md#a-fallback-model), a turn whose first model call failed for a while goes on at the model you named for the bot.

- **What it gets:** the whole conversation, as the bot's own provider would, for each turn that moves.
- **A second company:** when the fallback's provider isn't the bot's own, such as OpenAI for a bot on OpenRouter, that company gets the conversations of the turns that move. Name it in your notice.
- **What stays behind:** the earlier reasoning, which only the provider that wrote it can read. Native content goes only to its own provider.
- **What doesn't move:** voice and moderation stay with the bot's own provider or `services`, and eval cases run on the bot's own model.

## Subprocessors

| Who | When | What they receive |
| --- | --- | --- |
| OpenAI | Always, unless every bot runs on another [provider](providers.md) (`openRouter()`, `anthropic()` or an adapter) and nothing else uses OpenAI, such as `services` or `openaiEmbedder()` | Everything under [At OpenAI](#at-openai), or with another provider, what `services` and `openaiEmbedder()` send it |
| OpenRouter, and the company that runs the model | For the bots whose provider is `openRouter()` | Everything a model request holds. See [With OpenRouter](#with-openrouter) |
| Anthropic | For the bots whose provider is `anthropic()` | Everything a model request holds, files inline, and the pseudonym as `metadata.user_id`. See [With Anthropic](#with-anthropic) |
| The provider of a bot's fallback model | With `fallback`, for the turns that move to it, also when it is another company than the bot's own provider | Everything a model request holds. See [With a fallback model](#with-a-fallback-model) |
| Cloudflare | With `security.humanVerifier: turnstile(…)` | The visitor's browser runs the Turnstile widget; your server sends its token. See [At Cloudflare](#at-cloudflare) |
| Upstash | With `@boldare/askdare-upstash` | Rate-limit counters, whose names hold IP addresses, visitor IDs and conversation IDs. With `upstashTurnLog()`, the [turn log](#turn-log): the text of answers being written, for a few minutes |
| Your hosting provider, such as Vercel or Heroku | Always | Every request to the app, with IP addresses, and the server log |
| Your error monitoring | With `onError` | Error reports, without message contents or API keys |
| Your metrics or tracing | With `onUsage`, e.g. through `@boldare/askdare-otel` | Turn reports: counters, timings and pseudonyms, without message text |
| Your handoff receiver or mail provider | With `onHandoff` | Requests for a person: contact details, and message content if you turn it on. See [Handoffs and leads](#handoffs-and-leads) |
| HubSpot | With `@boldare/askdare-hubspot` | Each request for a person as a ticket: contact details, and message content if you turn it on. A contact with the visitor's email, and your `legalBasis` on a new one where HubSpot requires it. By default, HubSpot adds a company from the email's domain. See [Handoffs and leads](#handoffs-and-leads) |
| Slack | With `@boldare/askdare-slack` | Each request for a person as a message in your channel: contact details, and message content if you turn it on, with an encrypted reference to the conversation in its metadata. With live chat, every message the visitor writes until the chat ends. With `handoff.live.wholeConversation`, the conversation's earlier messages too: the visitor's, the bot's and the team's. It stays there under your workspace's retention, and deleting the conversation in askdare doesn't delete it from Slack. See [Live chat](#live-chat) |
| Zendesk | With `@boldare/askdare-zendesk` | A ticket per request for a person: the visitor's name and email as requester, and a private note with the report's fields and the content the bot allows. See [Zendesk](handoff.md#zendesk) |
| Your CRM, or wherever `onLead` sends leads | With `onLead` | What visitors type into forms |
| The host of your admin store (Postgres, Upstash) | With `admin.store` | Usage records, ratings with comments, and transcripts if you turn them on. With `admin.console.live`, the list of live chats, with colleagues' names. See [Admin store](#admin-store) |
| The operator of an MCP server | With `@boldare/askdare-mcp` | The arguments of each call of its allowed tools, which can include what the visitor typed, and the headers you send it. See [Tools from an MCP server](tools.md#where-the-data-goes) |

Your tools may send data to further services of your own.

## Rotating secrets

### `CHAT_SECRET`

`CHAT_SECRET` has two jobs:

- **It encrypts every token and handle askdare hands out:** visitors' session and resume tokens, the handles of uploaded files, ratings, forms and approvals, history cursors, the console's sessions and conversation references, and the short-lived tokens of `askdare doctor` and `askdare eval`.
- **It keys every pseudonym:** the HMACs of visitors, users and conversations in the reports, the admin store and the [`safety_identifier`](#safety_identifier).

`CHAT_SECRET_PREVIOUS` helps with the first job only.

- **With `CHAT_SECRET_PREVIOUS`:** put the old secret there and set a new `CHAT_SECRET`. Every token sealed with the old secret still opens, and new ones use the new secret. Remove the old one after 30 days, when the last resume tokens expire. The steps are in [Going public](going-public.md#rotating-the-chat-secret).
- **Without it:** every visitor loses access to their current conversation. The chat forgets it and starts a new one at the next message, and files uploaded but not yet sent must be attached again. The old conversations stay in your conversation store (your OpenAI project by default), and nobody can reach them through the chat any more. `doctor` and `eval` need the new secret at once. Use this only when the old secret may have leaked.

**What changes even with `CHAT_SECRET_PREVIOUS`.** Pseudonyms use the current secret only, so from the deploy on:

- **Visitors and users get new pseudonyms.** The `visitor` in `onUsage`, `onFeedback`, `onTranscript`, `onHandoff` and `onLead` reports, the pseudonym in new admin records and the `safety_identifier` sent to OpenAI all change, and so does the conversation's pseudonym in `onUsage`. Anything that counts distinct visitors over time, such as your own analytics fed by `onUsage` or a dashboard handler of your own, counts a returning visitor as new from that day, and a conversation that spans the rotation reports under two pseudonyms. Records already stored keep the old ones. The console's built-in dashboard counts conversations, turns, ratings, leads and handoffs, not visitors, so its numbers carry on.
- **A deletion request by pseudonym needs both.** One person's records from before and after the rotation carry different pseudonyms. Look for both, or find the records by conversation, until the old ones are swept.
- **Prompt experiments split again.** A visitor's bucket comes from their pseudonym ([Split new conversations](prompt-versions.md#split-new-conversations)), so new conversations are bucketed again, as when the experiment's `name` changes. Conversations already started keep their version.
- **Every console session ends.** A session carries a fingerprint, which is a pseudonym, so every open console is signed out at its next request. Sign in again. Conversations open in the console close with it: their references are sealed for one session, which is 15 minutes, or up to `admin.console.live.sessionHours` for a user who may answer live chats, so no older link to a review exists that could break. The playground's own conversations belong to a pseudonym of whoever signed in, so after the rotation it can't continue or delete earlier ones. They still show in **Conversations**.
- **Work in flight at the deploy.** A few short-lived guards are keyed by pseudonyms too. An answer streaming during the deploy can't be picked up again with `POST /resume`. A card waiting for approval reads as expired after a reload. A form sent just before the deploy can be sent once more. A handoff retried across the deploy gets a new ID, so a receiver that deduplicates by ID may see it twice. The widget no longer marks the answers this browser rated before the rotation; the ratings themselves are in your reports.
- **`askdare doctor` and `askdare eval`** sign their requests with the `CHAT_SECRET` in their environment. Before the deploy, the app accepts only the old secret. While it holds the old one in `CHAT_SECRET_PREVIOUS`, it accepts both. Once that is removed, only the new one works. So change the secret in CI and in the `--env-file` you run `doctor` with right after the deploy, not after you remove the previous secret. A CI job that starts its own copy of the app with its own secret isn't affected.
- **Nothing is deleted.** Conversations, files, admin records and transcripts stay where they are, with their old pseudonyms, until their retention or a sweep removes them.

### `IDENTITY_SECRET`

There is no previous-secret setting for `IDENTITY_SECRET`. When you change it:

- Identity tokens signed with the old secret are refused: a chat already open asks its visitor to reload the page, and a new one is anonymous. Change the secret in your site's backend and in the askdare app at the same time.
- Signed-in visitors with an open chat become anonymous at the next session renewal, within about 15 minutes.
- Conversations started while signed in are bound to the old secret. Their users can't resume, read or delete them in the chat any more, and they stay in your OpenAI project.

## For your privacy notice

- [ ] Name OpenAI, and Upstash and Cloudflare if you use them, as processors, and your hosting provider. With `provider: openRouter()`, name OpenRouter and the providers it may pass messages to. With `anthropic()`, name Anthropic, with the retention of each bot's model, and say that it has no EU region.
- [ ] If you turn on `moderation`, say that messages or answers are also checked by OpenAI's moderation.
- [ ] Say where conversations, including what visitors type and attach, are stored: at OpenAI by default, or in your own database. Say how long, and how visitors delete them. At OpenAI, deleting a conversation doesn't erase its messages ([What deleting does at OpenAI](#what-deleting-does-at-openai)).
- [ ] If you moved conversations from OpenAI to your own store, say that copies were made, that the originals stay at OpenAI until you delete them there, and that deleting them there doesn't erase their messages.
- [ ] Describe the `localStorage` entries and their purpose: the conversation, and the ratings if you use `onFeedback`.
- [ ] With `widget.launcherGreeting`, describe the `sessionStorage` entry on your site that keeps the greeting away once dismissed.
- [ ] If you collect ratings, say that visitors' comments reach you and how long you keep them.
- [ ] If you use `onTranscript`, say that you keep copies of conversations, where, for how long, and how visitors ask for theirs to be deleted.
- [ ] If bots hand over to a person, say what the request carries (contact details, and the summary or messages if you turned them on), who receives it, and how long your team keeps it.
- [ ] If bots show forms, say what each form collects, for what, where it goes, and how long you keep it. Word a `consent` field to match.
- [ ] If your team answers live chats in the admin console, say that team members read and write in the chat, that their names may show, and that the admin store keeps which conversation waits and who answers.
- [ ] If you set an admin store, name its host, say that ratings' comments (and transcripts, if on) are kept there, and for how long.
- [ ] Say how people ask for their conversations to be deleted, and who handles it. With an admin store, an `owner` deletes them in the console ([Deletion requests](admin.md#deletion-requests)); copies your hooks made are yours to delete as well.
- [ ] Mention IP addresses in rate limits and their retention.
- [ ] If the turn log is in Upstash, say that answers are kept there for a few minutes while they are written.
- [ ] Decide on a retention policy for conversations. With your own store, name its database host as a processor, and sweep conversations older than the policy allows.
- [ ] With attachments, say where files are kept: at OpenAI for 30 days by default, or with a file store in your bucket for `files.retentionDays`, with its host as a processor.
- [ ] Keep the AI disclosure, and link this notice from it with `privacyUrl`.
