# @boldare/askdare

## 0.10.0

### Minor Changes

- 6fd5c0e: `AdminStore` has an optional `liveChats` member: the list of live chats the admin console answers from (ADR-0055). An entry holds the bot, the conversation, the live channel's target, the state (`waiting`, `live` or `missed`), when the chat opened, its latest activity and the name of the colleague who answers. It holds no message text and no visitor's name. Only an app with `admin.console.live` writes to it.
  
  The new types are `AdminLiveChat` and `AdminLiveChats`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement them. `adminStoreContract` from `@boldare/askdare/testing` checks them for a store that has the member. A store of your own without it passes as before.
  
  Deleting a conversation removes its entry, and `sweep()` removes entries without activity within `admin.retentionDays`. A deleted conversation and a removed chat leave a mark for an hour, so a write that arrives late can't bring the chat back. A mark holds a hash, never the conversation's ID.
  
  **Postgres:** the admin part gets migration 5, which adds the tables of the list and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then deleting a conversation and `sweep()` fail, since both also clear the list, and `askdare doctor` reports the schema as behind. What else fails without this version's migrations is under `@boldare/askdare-postgres`.
  
  **Upstash:** no migration. The list lives under `<prefix>admin:`, and no key name holds a conversation ID.
- 4772544: New package `@boldare/askdare-anthropic`: bots on Claude, straight from Anthropic's API with its official SDK (ADR-0047). Pass `anthropic()` as `provider` in `createChatHandler`, for every bot or from a provider function.
  
  ```ts
  import { anthropic } from '@boldare/askdare-anthropic';
  import { createChatHandler } from '@boldare/askdare/next';
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    provider: anthropic(), // ANTHROPIC_API_KEY, read on the first request
  });
  ```
  
  - **Options.** `apiKey`: a given key is the only one used, and an empty one answers `bot_unavailable`. `baseURL`: https, or http on this machine. `models`: `{ [id]: { replies: 'off' } }` turns reply options off for a model. Otherwise they are asked for before the answer.
  - **What it sends.** Text and tools, prompt caching with a 5-minute lifetime, `model.reasoning.effort` as Claude's effort (`low` to `max`), and the end-user pseudonym OpenAI gets. Claude's reasoning goes back only where everything before it is unchanged. Instructions that change between turns cost the earlier reasoning and part of the cache, and outside production it warns once.
  - **Output limit.** 4,096 tokens per call unless the bot sets `limits.maxOutputTokens`, and 1,024 on a turn's last step. Budgets reserve as much and settle on real usage.
  - **A declined answer** ends with `content_filter`. None of its calls run, and later requests leave that turn out.
  - **Errors.** A bad key, an unknown model, no credits or a spend limit answer `bot_unavailable`. A conversation too long for the model answers `error.conversationTooLong`. Rate limits, overload and server errors answer `upstream_error` with `Retry-After`.
  - **Keys.** It reads `ANTHROPIC_API_KEY` only when no `apiKey` is given, and honours none of the SDK's other variables: not its base URL, custom headers, log level, tracing or other credentials. Only known headers go out, the key's last. Redirects aren't followed, and errors are logged without their message.
  - **`askdare doctor`** checks the key and each bot's model with the free models endpoint. Then one free token count with a system message finds an account without credits and a model that refuses such messages.
  - **Refused at startup:** no conversation store of your own, `knowledge.vectorStoreId`, `webSearch`, `moderation` and `voice` unless `services` names them, `attachments` without `files`, `limits.compactAt`, `eval.serviceTier`, `model.verbosity`, and an effort Claude doesn't take.
  - **No charged cost.** Anthropic returns tokens, not a price. Set `prices`, with `cacheWrite`, in the admin dashboard.
  
  In `@boldare/askdare`, for model adapters (experimental):
  
  - `ModelCall.maxOutputTokens` is `undefined` when the bot sets no `limits.maxOutputTokens` and the call isn't a turn's last step. The adapter then sends `capabilities.defaultMaxOutputTokens`.
  - `ModelCapabilities.reasoningEfforts` lists the values of `model.reasoning.effort` an adapter takes. A bot with another value is refused at startup.
  - `modelAdapterContract` checks that an adapter answers a call without an output limit.
  
  Bots on OpenAI and OpenRouter send and behave as before.
- 7b7207f: `@boldare/askdare-anthropic` now takes attachments, answers from your own knowledge index and grades eval runs (ADR-0047, decision 4).
  
  - **Attachments.** With `files` in `createChatHandler`, a bot on Claude takes images (PNG, JPEG, WebP and GIF) and PDFs. Every turn sends their bytes inline from your file store, never to Anthropic's Files API. Without `files`, `attachments` is still refused at startup. A file Claude can't read answers "This message cannot be processed.", and later turns leave that message out.
  - **Knowledge.** `knowledge.index` works as on OpenAI. Claude searches your index and cites with askdare's own markers, which survive a reload and a change of provider. `knowledge.vectorStoreId` stays refused.
  - **The eval grader.** `anthropic({ models: { [id]: { structuredOutputs: true } } })` lets that model grade eval runs with Claude's structured outputs. `eval.grader` on a model without it is refused at startup, as on OpenRouter.
  
  ```ts
  provider: anthropic({ models: { 'claude-sonnet-5-6': { structuredOutputs: true } } }),
  eval: { grader: { model: { id: 'claude-sonnet-5-6', reasoning: { effort: 'low' } } } },
  ```
  
  In `@boldare/askdare`, for model adapters (experimental):
  
  - `capabilities.model(id)` may return `structuredOutputs: true`. Such a model may be `eval.grader`. askdare sends it one call with `outputSchema`, no tools and the grader's prompt, and reads the verdicts from its answer. `eval.grader` on a model without it is refused at startup, or answers `bot_unavailable` when a provider function first returns the adapter. Before, every adapter refused graded cases.
  - `ModelCall.outputSchema` is set on that call. When the provider says the answer broke the schema, end with a `done` without a message. The case is then reported as not graded.
  
  Bots on OpenAI and OpenRouter send and behave as before.
- 020cdc3: `@boldare/askdare-anthropic` can let Anthropic try another model after a refusal (ADR-0047, decision 4). It is off by default and set per model:
  
  ```ts
  anthropic({ models: { 'claude-sonnet-5-6': { refusalFallback: true } } })
  ```
  
  - When that model declines, Anthropic retries on the model it recommends, a beta of its API. Another model then answers. The visitor gets one answer, and a call the declining model began never runs. A refusal from the last model ends the turn as before.
  - Not every model has a fallback. `askdare doctor` checks the bot's model, and a model that refuses the option answers `bot_unavailable` with what to change.
  - Turning the option off later keeps stored conversations working.
  - Anthropic's API takes the option: its live tests passed. A real handover after a refusal hasn't run live.
  
  Every attempt counts in budgets and reports, at its own model's price. `ChatUsageReport` has an optional `usageByModel`: each model's tokens when more than one model ran in a turn. `model` is still the model that answered. `AdminTurnRecord` has the same field. A part without tokens adds no row, and `adminStoreContract` checks that. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` add each part to its model's daily row and count the turn once, so the dashboard prices each part at its model. `adminStoreContract` checks it. A store of your own fails that check until it handles the field, and until then counts the whole turn under `model`. The experimental `ModelEvent` `done` has an optional `attempts` for a call that a provider ran on more than one model.
- 8fc1138: askdare's own chat shows when messages were written (ADR-0058): in the widget, inside a page, on a bot's own embed page and with the headless parts.
  
  - By default the messages of a live chat show times, from the request on. A separator names each day ("Today", "Yesterday", then the date, in the visitor's language), unless every message is from today. One small time goes under the last message of each group that one author wrote within five minutes. The full date and time show on hover, focus or a tap, until Escape, and screen readers read them from the time itself. Nothing about times is announced. Other messages show no time unless the bot asks for it. To keep the chat as before, set `widget.times: false`.
  - `widget.times` in `defineBot` sets where and how. It takes `true`, `false`, `'live'`, `'all'` or an object with `show` (`'live'` by default, `'all'` or `false`), `messages` (`'group'`, `'each'`, `'hover'` or `false`), `days` (`true` by default), `groupMinutes` (1 to 60, default 5) and `clock` (`'auto'`, `'12h'` or `'24h'`). `clock` also sets the time on a live chat's lines. An unknown key or a value out of range stops `defineBot` with the option's name.
  - Times come from the conversation store. A message sent or received in the open page takes the page's clock until the history has one. On OpenAI Conversations a reloaded message has no time.
  - New parts: `message-time` (with the full date in `data-full`, and `data-hover` for `messages: 'hover'`), `day` and `day-label`. They take the theme's muted text and border colours.
  - New in `@boldare/askdare/react`: `MessageTime` and `Day`, with `MessageTimeProps` and `DayProps`. Each takes a function for its content. `ChatMessage` gains `at` and `ChatWidget` gains `times`.
- 480e07e: The admin console's API answers live chats (ADR-0055). Without `admin.console.live`, the console behaves as before.
  
  - With `admin.console.live`, a user with its `role` (`reviewer` by default) and a bot with `handoff.live` in their scope can list the live chats, read one from its first message, reply, end it, take a missed chat off the list and say that they take chats. Every request checks the role, and the bot of the conversation itself.
  - Such a user's session is renewed while the console is open, up to `sessionHours` (8 by default) from the sign-in. Removing the user, changing their role or bots, or rotating `ADMIN_SECRET` still ends it at the next request. Renewals don't count against the sign-in limits.
  - With `admin.console.live`, the console reads `name` from the identity token a user signs in with, cleaned as a live channel's names are, and keeps it in the sealed session. Colleagues see it. The visitor sees it only with the bot's `handoff.live.names`.
  - `admin.console.live.onAction` now hears `join`, `reply`, `end` and `done`, with the subject, the bot, the conversation's ID and the time. Never the text.
  - A conversation's review in the console shows what the visitor wrote to the team during a live chat.
- 3d5ec90: The handler can run a live chat that the admin console answers (ADR-0055). Without `admin.console.live`, nothing changes.
  
  - `admin.console.live` in `createChatHandler`: `true`, or an object with `role` (`'reviewer'` by default, `'developer'` or `'owner'`), `notify` (by default the app's `onHandoff` when there is no `liveChannel`, a function such as `emailHandoff()`, or `false`), `url`, `offer` (`'always'` or `'open'`), `checkSeconds` (3 to 15, default 5), `sessionHours` (1 to 24 or `false`, default 8) and `onAction`. It needs `admin.store` with `liveChats`. A value out of range or an unknown key stops the route from loading.
  - A bot with `handoff.live` needs a `liveChannel` or `admin.console.live`. With the console alone, a request opens a chat that only the console can answer, and the notice hears of it first. A bot with a handoff form then needs a notice, since askdare stores no form values. `handoff.live.wholeConversation` still needs a `liveChannel`.
  - `offer: 'open'` offers a person only while someone who may answer has the console open and takes chats. It is the default without a live channel and without a notice. The bot's own `available` still applies. A bot with 200 open chats offers nobody until one ends. A handoff form sent when nobody is there any more is kept as a message.
  - With a live channel too, chats open there as before, and the console lists them. If the channel can't open a thread, the chat opens for the console when someone has it open.
  - `LiveChannel` has an optional `post()`. askdare calls it after a reply written in the console is stored, so the channel's thread shows it. `memoryLiveChannel()` records it and has a `post: false` option.
  - `ChatHandoffReport` has an optional `live: { url? }` when a request opens a live chat in an app with `admin.console.live`. `emailHandoff()` then says that the visitor is waiting now, with the link. `webhookHandoff()` sends it with the report.
  - The list of live chats in the admin store is kept up to date. It holds no message text and no visitor's name. Deleting a conversation removes its entry.
- 5d81d63: The admin console's Live view has **Settings**, where the people who answer change each bot's live chat settings (ADR-0057). It shows with `admin.console.live.settings`. Without that option, the Live view looks and works as before.
  
  - For each bot in the user's scope: whether live chat is on, where its chats are answered, the minutes a visitor waits, the minutes before a quiet chat ends, whether visitors see colleagues' names and, for a bot with `handoff.unavailable`, the message while nobody is available. Each field shows the code's value, the saved one and who changed it last and when.
  - **Save** stores a bot's changed fields at once. **Use the code's value** drops a saved value. A saved value applies to new requests within 30 seconds.
  - If someone saved the bot's settings after they were read, nothing is saved, and the view shows their change first. Your edits stay for the next Save.
  - Turning live chat off says what visitors get instead.
  - A user whose role is below `settings.role` reads the settings only. A field left out of `settings.fields` shows the code's value, marked "Set in code". A saved value that no longer passes its check is marked as not applied.
  - The settings load in a chunk of their own, the first time they open.
  
  No public API changes.
- 9a8c2a5: The admin console has a Live view (ADR-0055). It shows for a user who may answer live chats, in an app with `admin.console.live`. Without that option, the console looks and works as before.
  
  - The list shows the waiting, live and missed chats of the user's bots, with the bot, how long ago the visitor asked and who answers. A chat opens with the whole conversation, older parts page by page, and the bot's reason and summary when it asked for a person.
  - A reply joins the chat. Enter sends and Shift+Enter breaks the line, up to 4,000 characters. A text that wasn't stored stays in the field, and sending it again stores it once. A second person is asked to confirm before their first message. **End chat** brings the bot back, and **Done** takes a missed chat off the list.
  - **Taking chats** tells askdare that someone is there, which `offer: 'open'` needs. It starts off, and lapses three minutes after the tab stops answering. The view says so on return.
  - The number of waiting chats shows on the Live tab and in the page's title. After one click, a new chat also plays a short tone and, where the browser allows it, shows a notification while the tab is hidden. Neither quotes the visitor.
  - The session is renewed while the console is open, up to `sessionHours`. Drafts stay in the page's memory only, and the view warns in the last 10 minutes of the session.
- 269ee4f: The admin console shows when messages were written (ADR-0058).
  
  - History messages carry an optional `at`, in epoch milliseconds, from the time the conversation store wrote them. It comes in `POST /history`, with a person's messages in `POST /live` and in the console's threads. It is absent when the store doesn't know, as with OpenAI Conversations, so a reloaded message there has no time. Older clients ignore it.
  - The Live view and the review of a conversation show a separator per day ("Today", "Yesterday", then the date) and one time under each group of messages one author wrote within five minutes. The full date and time show on hover, focus or a tap, until Escape, and screen readers read them from the time itself. Nothing about times is announced. The review no longer prints a date beside each visitor's message.
  - `admin.console.times` sets where and how. It takes `true`, `false`, `'live'`, `'all'` or an object with `show` (`'all'` by default in the console, `'live'` or `false`), `messages` (`'group'`, `'each'`, `'hover'` or `false`), `days`, `groupMinutes` (1 to 60, default 5) and `clock` (`'auto'`, `'12h'` or `'24h'`). Its type is `MessageTimes`, from `@boldare/askdare` and `@boldare/askdare/next`. An unknown key or a value out of range stops the route from loading, with the option's name.
- 9ca1f1d: `askdare doctor` warns when a bot's instructions change from one read to the next, on a provider that checks that a conversation is append-only, such as Claude through `@boldare/askdare-anthropic`. It reads every prompt version's instructions twice, at least a second apart, for an anonymous visitor in the bot's language. On such a provider each change between two turns misses the prompt cache and can drop the earlier reasoning, so answers cost more. Instructions with the time to the second, a random value or a counter get the warning. A date or a clock in minutes rarely changes within that second, and the adapter's own warning outside production still sees every change. A version whose instructions throw or return no text on only one of the two reads fails the check. No line quotes the instructions. `doctor` takes up to a second longer for each such bot. Bots on OpenAI and OpenRouter get no new line, and no bot changes at runtime.
- 6c60ba8: `createChatHandler` takes `fallback`, a function that names another model for a bot. When the bot's own model fails for a while, that model answers the rest of the turn (ADR-0047, decision 10). It is off unless set.
  
  ```ts
  const backup = openai({ apiKey: process.env.BACKUP_OPENAI_API_KEY });
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    fallback: ({ botId }) => (botId === 'support' ? { provider: backup, model: 'your-backup-model' } : undefined),
  });
  ```
  
  - **When.** The turn's first model call failed after the usual retries, and the bot's provider calls the failure temporary, such as a rate limit, a server error, an overload, a timeout or a lost connection. Nothing had reached the visitor and no tool had run. Never after a refusal, a blocked message, a spend limit or another setup error. Never in a turn that answers an approval card, in a compacted conversation, or for `askdare eval`. The console's playground falls back like the chat.
  - **For how long.** The rest of that turn. The next turn tries the bot's own model first.
  - **What it takes.** `{ provider, model }`: any provider that `provider` takes, and a model as `defineBot` takes it. The bot's own model settings don't carry over. The function gets `{ botId }` only, and returns `undefined` for a bot without a fallback.
  - **What it needs.** A conversation store that keeps items, and `files` for bots with attachments. `createChatHandler` throws otherwise.
  - **Checks.** The bot is checked on the fallback's provider, with the fallback's model, when it first gets it. `askdare doctor` checks it too, after a line that says where the conversation goes.
  - **When the fallback can't be had.** When the function fails or the bot fails its checks, the turn ends with the bot's own error. `onError` also gets `bot_unavailable` in askdare's words, never the function's error. When the fallback's own call fails, the turn ends with that error.
  - **Reports.** `onUsage` gets the model that answered, and `fallbackFrom: { model, provider }` names the bot's own. `onError` still gets the bot's own failure. The fallback's call reserves its own budget. A turn that moved has no `costUsd`, since the bot's failed call may have been billed.
  - **Privacy.** The conversation goes to the fallback's provider, which is a second company when it isn't the bot's own. The earlier reasoning stays behind, and the prompt cache starts empty.
  
  Admin store: `AdminTurnRecord` has `fallback?: true`, and `AdminDayRow` has `fallbackTurns?: number`, the turns that moved to a fallback model, on that model's row. A row without it reads as 0. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` count them. **A store of your own must count them too, or it fails `adminStoreContract`:** add each turn with `fallback` to `fallbackTurns` in the row of the model that answered. The dashboard of `@boldare/askdare-admin` shows them with the turns.
  
  **Postgres:** admin migration 6 adds `fallback_turns` to the daily turn table, with a default of 0. Run `npx askdare-postgres migrate` before you deploy. Until then this version can't write turns to the admin store or read the dashboard's days, though the chat goes on.
  
  **Upstash:** no migration.
  
  Bots without `fallback` behave as before.
- 9fb7455: After a live chat that nobody joined, a bot can offer its form for a message, its words and its link. `handoff.unavailable.afterMissed` in `defineBot` turns it on. It needs `handoff.live` and something to offer, and it is off by default. Without it, nothing changes.
  
  Once a request has waited `waitMinutes` and nobody joined, the server stores the offer with the chat's `missed` note. askdare's chat shows it right after the line that says nobody could join, and so does a reload. A visitor who already left an email with the request gets the words and the link without the form. The `message` and `link` functions get the request's language and no identity.
  
  The message goes where a message left while nobody is available goes. With `onLead`, its source has `why: 'missed'` and `missedId`, the `id` of the request nobody joined. Without `onLead`, `onHandoff` gets it with `available: false`, an `id` of its own and `missedId`. It doesn't count as another handoff. The email and Slack texts of such a report name the missed chat's handoff ID.
  
  New: `afterMissed` on `HandoffUnavailable`, `missedId` and `why: 'missed'` on `ChatLeadReport`, `missedId` on `ChatHandoffReport`, and `afterMissed` in `ChatConfig.handoffUnavailable`, which a bot with the option now gets also without the button. Code that switches over every value of `why` needs a case for `'missed'`.
- a94c799: askdare's own chat acts on `handoff.unavailable` while nobody is available, in the widget, inside a page and with the headless parts.
  
  - `HandoffButton` hides while the server says no person is offered (`hide: true` or `'button'`), and comes back with the next answer that offers one. For such a bot it first appears with an answer that offers a person. If it had focus when it went, the message field gets it.
  - `HandoffStatus` shows your `message` in place of the default text, and your `link` as a real link (part `handoff-link`) that opens in a new tab without a referrer. The chat checks the link again and shows none that isn't `https:`, `mailto:` or `tel:`. A form for a message is titled with your `message`. After a reload the chat shows the same words, in the language they were sent in.
  - Pressing "Talk to a person" while the handoff's form is open and unsent brings the visitor to that form and sends no request.
  - For a bot with `handoff.unavailable`, a press sends the chat's language, so `available`, the words, the form and `onHandoff`'s report get the visitor's language, as a handoff by the model does. Other bots send none, as before.
  
  The public configuration says whether a bot has `handoff.unavailable` and hides its button, never whether anyone is available. The default look shows a handoff's status after the answer's forms.
  
  New: `handoffMessage` and `handoffLink` on `ChatMessage`, `handoffOffered` on `ChatState`, and `handoffUnavailable` on `ChatConfig`.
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
- 33ba7e3: A bot chooses where its live chats are answered, with `handoff.live.answerIn` (ADR-0057). Without it, nothing changes.
  
  - `'both'`, the default, opens a chat wherever `createChatHandler` has set something up, as before: the `liveChannel`, `admin.console.live` or both.
  - `'channel'` opens it in the `liveChannel` only. The chat stays off the admin console's list, the console can't reply to it or end it, and its handoff report carries no `live`.
  - `'console'` opens it in the admin console only. Nothing reaches the `liveChannel`: no request, no visitor's message, no reply and no end. The team hears of it through `admin.console.live.notify`, else `onHandoff`, and `offer` takes the default of an app without a channel.
  - A value that names a place the handler hasn't set up stops the route from loading. So does `'console'` with `wholeConversation`, or with a form whose details nothing would receive.
  - A chat keeps the place it opened in when the value changes.
  - `askdare doctor` says where each bot's live chats are answered.
- 4d63448: The admin console can keep each bot's live chat settings, so the people who answer change them without a deploy (ADR-0057). Off unless `admin.console.live.settings` is set. Without it, nothing changes and nothing more is read.
  
  - `settings: true`, or `{ role, fields }`. `role` is the least role that may change them, `'owner'` by default. Others who may answer read them. `fields` lists which of `enabled`, `answerIn`, `waitMinutes`, `idleMinutes`, `names` and `message` can be changed, all by default.
  - The code gives each value and the console an override. A saved value applies on every instance within 30 seconds, for new requests. An open chat keeps its place, and its timeouts follow the new values.
  - `enabled: false` treats a request as one made while nobody is available, and keeps a handoff form sent meanwhile as a message. Open chats go on. `message` replaces `handoff.unavailable.message`, for a bot that sets `handoff.unavailable`.
  - Every stored value is checked as the code's options are. One that no longer passes is ignored for the code's value, and `onError` hears the bot and the field. When the store can't be read, the last values read stay, or the code's before any. A chat never fails because of a setting.
  - A save checks the role, the bot's scope and `fields` on the server, and refuses to save over a change made since the read. `onAction` hears `{ action: 'settings', subject, bot, fields, at }`, with the fields' names and never their values. `ChatConsoleAction` is a union for this.
  - `askdare doctor` names the fields the console overrides for each bot, and warns about a stored value that no longer passes.
  - `AdminStore` has an optional `liveSettings` member with `get(bots)` and `put(bot, value, expectedVersion)`. New types: `AdminLiveSettings`, `AdminLiveSettingsRecord`, `AdminLiveSettingsChange` and `AdminLiveSettingsPut`, and from `@boldare/askdare/next`, `ChatHandlerAdminConsoleLiveSettingsOptions` and `ChatConsoleLiveSetting`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` implement it, and `adminStoreContract` checks it for a store that has it. `settings` with a store without it stops the route from loading.
  
  **Postgres:** the admin part gets migration 7, which adds the table `askdare_admin_live_settings` and changes no existing table. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying.** Until then the settings can't be read or saved, so the code's values apply, and `askdare doctor` reports the schema as behind.
  
  **Upstash:** no migration. The settings live in one hash under `<prefix>admin:`, keyed by bot, with no expiry.
- d195059: A person from the team can join a visitor's conversation from the admin console without a request (ADR-0055, decision 8). Off by default.
  
  - `handoff.live.join` in `defineBot` turns it on. It takes `true` or `{ checkSeconds, notice }`. It needs `admin.console.live`, and the route refuses to load when the bot's `handoff.live.answerIn` is `'channel'`. New type `LiveJoin`.
  - A review in the console of a conversation active in the last 10 minutes then has Join chat, for a user who may answer that bot. The first message joins, and the bot is silent until the chat ends, as after a request. While the bot is answering, the message goes out right after the answer. A chat that ended or was missed can be joined again. `onAction` hears `join` and `reply`, never the text. A join counts no handoff.
  - The visitor's chat looks for a person every `checkSeconds` (15 by default, 5 to 60, or `false` for never) while the page is visible, for 10 minutes after the last message. It shows the joined line and the reply, as after a request. `ChatConfig` gains `liveJoin`.
  - `notice` (on by default) adds "People from our team can read this chat and join it." to the AI notice. It is the new text `handoff.joinNotice`, in seven languages. `askdare doctor` warns when it is off, or when `widget.disclosure` is `false`.
  - A visitor's read of `POST /live` costs one store read fewer.
- 2e9c49c: The whole conversation when a live chat starts. With `handoff.live.wholeConversation`, the person who joins can read the conversation from its first message. The request keeps the newest messages, and the earlier ones follow in its thread, oldest first.
  
  ```ts
  defineBot({
    // …
    handoff: {
      content: 'transcript',
      live: { wholeConversation: true }, // or { maxMessages: 200, maxCharacters: 100_000 }
    },
  });
  ```
  
  - Off by default. It needs `handoff.content: 'transcript'`. With another content level the bot is refused at startup.
  - `maxMessages` is 1 to 1,000, default 200. `maxCharacters` is 4,000 to 400,000, default 100,000. They count back from the newest message the request carries, the request's own included. Older messages are left out, and the thread says how many.
  - The posting runs after the chat opens and never delays it. It stops when the chat ends, when the conversation is deleted, or after 150 seconds. Keep the route's `maxDuration` at least the bot's `turnTimeoutMs` plus 160 seconds. If the posts stop on an error or at the deadline, the thread says that earlier messages are missing, and `onError` hears the error's name only.
  - `LiveChannel` gains an optional `earlier(target, conversation, signal)`, with the new types `LiveEarlierConversation` and `LiveEarlierMessage` from `@boldare/askdare/next`, and `LiveWholeConversation` from `@boldare/askdare`. A bot with the setting and a live channel without the method is refused at startup. `memoryLiveChannel()` records the call.
  - `slackLiveChannel()` posts the earlier messages in the request's thread, in posts of at most 4,000 characters, about one a second. Each post starts with a line of its own, and every message is escaped and quoted under Visitor, Bot or Team.
  - More personal data goes to Slack and stays there under your workspace's retention. Deleting the conversation in askdare doesn't delete it from Slack.
  
  Bots without it behave as before.
- e87a8fa: Conversations can move from OpenAI's Conversations API into your own store and keep their visitors (ADR-0051).
  
  - `importOnReturn({ from, to, index })` from `@boldare/askdare/next` wraps your store. A returning visitor's conversation is copied from OpenAI the first time it is read, under its `conv_…` ID, so resume and rating handles issued before the move keep working. A visitor's delete, or a sweep through the handler, deletes the conversation at both places, also while a copy of it is being made. When OpenAI can't be reached, a delete fails and can be repeated, a sweep leaves the original and logs its ID, and a copy made during a delete can stay until a sweep.
  - `npx @boldare/askdare migrate conversations` copies conversations in bulk, from the admin store (`--from-admin-store`) or a list of IDs (`--ids`). Running it again resumes. It reads `ASKDARE_SOURCE_OPENAI_API_KEY` with `ASKDARE_SOURCE_OPENAI_BASE_URL`, else `OPENAI_API_KEY` with `OPENAI_BASE_URL`.
  - `--delete-source` deletes the original conversations at OpenAI once each copy is complete. An original whose copy changed in the last 5 minutes waits for a later run, unless this run made the copy. OpenAI keeps their messages: anyone with a key of that project and a message's ID can still read them. askdare can't erase them.
  - `ConversationStore` gets an optional `import(conversation)`, with the type `ImportedConversation`. The contract suite tests it when a store has it.
  - `openaiConversations({ apiKey, baseURL })` reads conversations from another OpenAI project or address. With both, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` stay with your own project.
  - `@boldare/askdare-postgres`: `postgresConversations()` implements `import` and lists imported conversations with `imported()`. Run `npx askdare-postgres migrate`: version 3 of the `conversations` schema adds a nullable `source_id` column and rewrites no rows. Until then the store works as before, and `doctor` reports the schema as behind.
  
  Reasoning and files don't move, and sources lose their links without `index`. Conversations nobody has the ID of stay at OpenAI. See Own your data.
- b924284: An experimental port for model adapters. A package can run bots on a model provider of its own. It implements `ModelAdapter`, one model call that streams events, and passes it to `modelProvider()` from `@boldare/askdare`. The handle goes to `provider` in `createChatHandler`, for all bots or from a provider function.
  
  ```ts
  import { modelProvider } from '@boldare/askdare';
  import { createChatHandler } from '@boldare/askdare/next';
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    provider: modelProvider(myAdapter),
  });
  ```
  
  - **askdare keeps the turn.** Budgets, tool argument checks, approvals, handoff, forms, reply options, guardrails, citations, the order of stored items and the protocol stay in core. The adapter turns one call into its provider's request, and the answer into events and items to store.
  - **What an adapter returns is checked.** Only text that was streamed is stored. Function calls run only when the answer stopped for them. Native items are kept only for the adapter's own provider. An empty answer is an error, and so is a call ID the conversation already has. Usage without tokens counts as unknown. Failures go through the adapter's `classify`, and their messages are never logged.
  - **Refused at startup**, as on OpenRouter: no conversation store of your own, `knowledge.vectorStoreId`, `webSearch`, `moderation` and `voice` unless `services` names OpenAI for them, `limits.compactAt`, `eval.serviceTier`, attachments without `files` or on an adapter that reads no files, and model settings the adapter doesn't list. With a provider function, such a bot answers `bot_unavailable` when it first gets the adapter, except for the conversation store and `files`, which a provider function needs at startup anyway.
  - **`modelAdapterContract`** from `@boldare/askdare/testing` runs an adapter through text, parallel calls, replay, every stop reason, a stream that breaks off, an abort and usage. The adapter's own fake API plays each scenario.
  - `ModelProvider` is now also exported from `@boldare/askdare`, and stays in `@boldare/askdare/next`.
  - **Experimental until 1.0.** A minor release may change the port, with a changeset.
  
  Bots on OpenAI and OpenRouter send and behave exactly as before.
- 14e8bce: A `native` item in a conversation can list the items it repeats: `covers`, their IDs. A model provider whose own format holds more than askdare's neutral items stores its content this way, appended together with them, and reads it back in their place. Every other provider reads the neutral items, so a bot that changes provider keeps what was said and done. `conversationStoreContract` now checks that an item store keeps `covers` and the IDs it names. A store that keeps each item as written, as the docs ask, passes without a change.
  
  On a provider that keeps refusing a conversation while a declined answer stays in it, a declined answer now runs none of its tool calls, the turn ends with `content_filter`, and a fixed note, `[askdare:declined]`, keeps the turn out of every later request. History still shows the visitor's message. `@boldare/askdare-anthropic` works this way. Bots on OpenAI and OpenRouter send exactly what they sent before.
- 115c91d: A provider and a key per bot. `provider` in `createChatHandler` also takes a function that picks one for each bot, and `openai()` gives OpenAI with a key of its own.
  
  ```ts
  import { createChatHandler, openai } from '@boldare/askdare/next';
  
  const docs = openai(); // OPENAI_API_KEY
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    provider: async ({ botId }) => (botId === 'docs' ? docs : providerFor(botId)),
  });
  ```
  
  - **The function** gets the bot's ID and nothing else. It runs for each operation that needs a model, so a rotated key works at once. Return the same provider while the key is the same. A new one means a new client.
  - **No silent default.** A function that returns nothing, throws, returns something that isn't a provider or takes longer than 10 seconds answers `bot_unavailable`. The log names the bot, never the error, which could hold a key.
  - **Checks per bot.** Each bot is checked when it first gets a provider, once per bot and provider. A bot that uses what its provider lacks answers `bot_unavailable`. `askdare doctor` resolves every bot and checks each with its own provider and key.
  - **With a function**, `conversations` must be a store that keeps items (`openaiConversations()` is refused), bots with attachments need `files`, and `openaiApiKey` can't be set.
  - **`openai({ apiKey, baseURL })`** keeps vector stores, moderation, voice and web search, on that key. It needs a store that keeps items, and `files` for attachments. With `apiKey`, it takes no organization, project, base URL or custom headers from the environment. It never follows a redirect.
  - **A given key never falls back.** `openai({ apiKey })` or `openRouter({ apiKey })` with an empty or undefined key answers `bot_unavailable` instead of using `OPENAI_API_KEY` or `OPENROUTER_API_KEY`.
  
  **Upgrading:** `openRouter({ apiKey })` used `OPENROUTER_API_KEY` when the key you gave was `undefined`. It no longer does, so the bot answers `bot_unavailable`. Leave `apiKey` out to use the variable. Nothing else changes without the new options.
- 54ffc92: Budgets reserve what a model call can really write. Before each call, askdare holds an estimate against `dailyTokens`, `dailyTokensPerIp` and `globalDailyTokens`. Its output part is now the bot's `limits.maxOutputTokens` when the bot sets it, and otherwise the default of the bot's provider. Step `limits.maxSteps`, always a turn's last, still holds `limits.maxOutputTokens`, 1,024 unless the bot sets it.
  
  - **On Claude** through `@boldare/askdare-anthropic`, a bot without a limit of its own now holds 4,096 output tokens for each call before step `limits.maxSteps`, as much as the call may write. It held 1,024 before, so parallel turns could pass a daily budget further than on OpenAI.
  - **With a provider function**, each bot holds its own provider's default.
  - **With `fallback`**, the fallback's call holds what the fallback's model can write. When that is more than the bot's own model writes, the call already held for the next step is raised by the difference.
  - **Model adapters:** `ModelCapabilities` has a new required field, `defaultMaxOutputTokens`. It is what the adapter sends when `ModelCall.maxOutputTokens` is undefined, from 16 to 128,000 tokens. Add it to your adapter. `modelProvider()` checks it once and throws a `TypeError` without it.
  
  Settling on real usage is unchanged. Bots on OpenAI and OpenRouter reserve exactly what they did.
- b600f45: Voice and moderation from a provider you name. `services` in `createChatHandler` says who transcribes dictations and who moderates messages, so a bot on another provider, such as OpenRouter, can keep `voice` and `moderation`.
  
  ```ts
  import { createChatHandler, openai, openRouter } from '@boldare/askdare/next';
  
  const speech = openai({ apiKey: process.env.SPEECH_OPENAI_KEY });
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots,
    conversations: postgresConversations(),
    provider: openRouter({ models }),
    services: { transcription: speech, moderation: speech },
  });
  ```
  
  - **Never implied.** An `OPENAI_API_KEY` in the environment isn't enough. A bot whose provider has no transcription or moderation is still refused, and the message now names `services.transcription` or `services.moderation`.
  - **For every bot that uses it.** A named service transcribes or moderates for each bot with `voice` or `moderation`, bots on OpenAI included.
  - **`openai()` or a function.** A function gets `{ botId }` and returns `openai()`, with the rules of a provider function. It runs for each operation. When it returns nothing, throws, returns something else or takes longer than 10 seconds, the bot answers `bot_unavailable`, and the log names the bot and the option, never the error. Other providers, such as `openRouter()`, are refused.
  - **`askdare doctor`** checks each service's key and model for every bot that uses it, and says where the bot's recordings and messages go.
  - New type: `ChatHandlerServicesOptions`, from `@boldare/askdare/next`.
  
  Nothing changes without `services`.

### Patch Changes

- 6abca99: **Strangers can no longer use up your team's sign-ins to the admin console.** Every sign-in request counted toward 20 an hour for the whole app, so an outsider could use them up and keep colleagues out, and with live chat in the console, visitors without an answer. Only wrong credentials count now, and a right one still gets in after them. The limit of 5 a minute per IP address stays, and is shared where the app can't read the client IP, so check `trustProxy` for your host.
  
  Also fixed:
  
  - A visitor's delete that runs while `importOnReturn()` or `migrate conversations` copies the conversation holds when your store fails for a moment: deleting the copy is tried again, and a copy that stays is named in the log.
  - The words shown while nobody is available (`handoff.unavailable`) count toward the conversation's size, as the model reads them.
  - The console says "Someone from the team" for a live chat answered by someone without a name, not "Nobody yet".
  - The console's Doctor view and content filter message no longer name OpenAI for a bot on another provider, and the list beside an open conversation keeps its "Review" button in view.
  - `askdare doctor` accepts a route that exports the handlers of another module, such as `lib/chat.ts`, and takes `ANTHROPIC_API_KEY` in place of `OPENAI_API_KEY` with a warning, as it does `OPENROUTER_API_KEY`.
- 6d69c26: [Model providers](https://github.com/boldare/askdare/blob/main/docs/providers.md) has two new sections. [What each provider keeps](https://github.com/boldare/askdare/blob/main/docs/providers.md#what-each-provider-keeps) compares OpenAI, OpenRouter, Anthropic and an adapter of your own: where conversations live, what the provider keeps of a request, and whether it has an EU option. [Claude from Anthropic](https://github.com/boldare/askdare/blob/main/docs/providers.md#claude-from-anthropic) covers `anthropic()` from `@boldare/askdare-anthropic`: setup, options, what is refused, what Anthropic keeps, costs and errors, and what hasn't run live yet. [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#with-anthropic) and [Compliance](https://github.com/boldare/askdare/blob/main/docs/compliance.md) name Anthropic as a processor, with its retention per model, `metadata.user_id` and no EU region. The [threat model](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md) adds T58, on keys of several accounts in one process, a provider function and a second company through `services` or `fallback`, and T51 now describes `fallback`. `llms.txt` and the askdare skill know `provider`, `services`, `fallback`, `openai()`, `openRouter()`, `modelProvider` and `anthropic()`.
- 69203ec: The guides explain live chat answered in the admin console (`admin.console.live`).
  
  - `docs/handoff.md` has a section "In the admin console": a setup in ten minutes, one table of the console's options with their defaults and ranges, where each bot's chats open with `answerIn`, how the team hears of a chat, when a person is offered, replying, failures, startup refusals and warnings, and joining a chat nobody asked for. It also has a table of `handoff.live`'s options, the report's `live`, and the live channel's optional `post`.
  - `docs/admin.md` has the Live view, a colleague's `name` in the sign-in token, sessions renewed up to `sessionHours`, a reviewer's replies, the list of live chats in the admin store, and each rule a store of your own follows, as a list.
  - `docs/costs.md` counts the console's polls and store reads per store. `docs/privacy.md` covers the list of live chats and colleagues' names. `THREAT_MODEL.md` has T60, and `llms.txt` and the agent skill mention `admin.console.live`.
  - The Upstash README names the keys of the list of live chats.
- bf83ccf: Markdown renders with `marked` 18.4.4 (from 18.4.2). A long list item with many lines no longer takes seconds to parse, and some tables, emphasis, autolinks, task lists and code blocks in lists that parsed wrong are fixed. The React entry, the chat app and the admin console's Markdown grow by about 2.4 KB gzipped.
- b8649a3: In a live chat, the name of the person who writes is level with their face, and their message starts below both. Times under messages and the separators between days are smaller. The times on the lines of a live chat ("Anna joined the chat.") are no longer faded, so they keep the theme's contrast.
- 4327897: A new guide, [Keeping chat data in the EU](https://github.com/boldare/askdare/blob/main/docs/recipe-eu.md), for sites that must keep chat data in the EU: the setup, what each part and model route covers, what was tested and when, and what still leaves the region. The docs of `openRouter()`'s `baseURL` now say that its EU address sends requests to providers in Europe, the UK and Switzerland included. [Regional OpenAI endpoints](https://github.com/boldare/askdare/blob/main/docs/deployment.md#regional-openai-endpoints) follows OpenAI's page as read on 2026-12-26: files and vector stores are stored in Europe but not processed there.
- 71eb8de: The turn loop moves out of the OpenAI module into provider-neutral code. Nothing changes for apps.
- 984fb01: A function name the model made up no longer reaches the chat or your reports. `tool.status` and `onUsage` show `unknown` in its place, since such a name is the model's own text and no output check has read it. The model is still told which function doesn't exist.

## 0.9.2

### Patch Changes

- 30a2430: A request for a person that ends as `unavailable` no longer counts against `handoff.limits`. Before, a visitor who asked while nobody was available was told "You've already asked for a person" on the next try in the same conversation, even once someone was there, though nobody had been told. Requests that reach your team, fail on delivery or show the form count as before.

## 0.9.1

### Patch Changes

- a6e8276: The docs now say what deleting a conversation does with OpenAI's store: the conversation is gone, but OpenAI keeps its messages, also when each is deleted first. If you must be able to erase what a visitor wrote, use your own conversation store, such as `@boldare/askdare-postgres`. See [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#what-deleting-does-at-openai).
- 795c053: Live chat: a person's reply that arrives at the moment the bot's turn ends is no longer lost. Before, the server could take the chat for one that was over, tell the channel so and leave the visitor waiting.
- a6e8276: `askdare eval` stops at once and says so when the OpenAI project is out of credit or reached its spend limit, instead of retrying and reporting it like an outage.
- a6e8276: A form's `toModel` values now go through the bot's input checks (`onInput`, then `moderation`) before the model reads them, as a visitor's message does. The model gets a redacted value redacted, and never sees a blocked one; the form still arrives whole at `onLead` or `onHandoff`. Bots without input checks work as before.
- a6e8276: A message sent at the very moment a long conversation was compacted (`limits.compactAt`) no longer gets a "please wait" error: the turn goes on from the compacted conversation.
- 0c04d73: The README and the guides are grouped by topic, with new pages for the add-ons and for what's new in each release.

## 0.9.0

### Minor Changes

- d3543f4: The admin records now count web searches, so the dashboard can price them. `AdminTurnRecord` has `webSearchCalls`, the count `onUsage` already reports, set only when the turn searched; `AdminDayRow` sums it per day, bot, prompt version and model. `memoryAdminStore()` keeps it, and `adminStoreContract` checks that a store sums it and reads a turn without it as 0.
  
  If you wrote your own `AdminStore`, add `webSearchCalls` to your daily turn rows (absent reads as 0, so rows from before need no backfill), and run the contract again. Nothing changes for apps that use the stores askdare ships.
- 1db0ae9: Answers are marked as AI-generated for software, and bots say they are an AI when asked (AI Act, Article 50; ADR-0045). Both are on by default for every bot.
  
  - **`transparency.marking`:** an answer the model wrote carries `ai: true` on `message.end` and in `POST /history`, `ai` on `ChatMessage`, and `ai-disclosure="ai-autonomous"` on its `Message` element. Visitors see no difference. An answer that `onOutput` redacted keeps the mark; a person's message in a live chat has none. The field is additive: older clients ignore it.
  - **`transparency.selfDisclosure`:** one rule after the bot's instructions, about 60 tokens per model call. Asked whether it is a person, or taken for one, the bot is told to say it is an AI assistant, whatever persona it has.
  - **To turn either off:** `defineBot({ transparency: { marking: false, selfDisclosure: false } })`. `askdare doctor` lists each one that is off.
  - **`onTranscript`** reports gain `ai` and `model`. The console's transcripts say which answers are AI-generated, and by which model when it is known.
  
  These marks don't replace a watermark in the text itself. OpenAI's is off by default in the API: see [Compliance](https://askdare.vercel.app/docs/compliance#marking-of-generated-content) for how to turn it on.
- 04af9b6: `askdare eval` no longer runs a case nothing has changed for. Before a run, the app answers a fingerprint per bot, prompt version and language: a hash of the instructions with what askdare adds, the model and its settings, the tools, the knowledge (the vector store's files, or the index's `revision()`), askdare's version and, for cases with graded checks, the grader. A case whose hash and fingerprint match its baseline entry is reported from the baseline, shown as `=` and `"reused": true` in the JSON report, and costs nothing. It counts in the exit code as its baseline did. `--all` runs every case. `--update-baseline` re-runs only the cases that changed and keeps the other entries, unless you add `--all`. The estimate counts only the cases that will run. Baselines recorded before have no fingerprints, so nothing is reused until the next `--update-baseline`. Code can't be fingerprinted, such as your tools' handlers and the data they read, so run `--all` before a release.
  
  `KnowledgeIndex` has an optional `revision()`: a short string that changes whenever the synced content changes. Without it, the cases of a bot on that index always run. `knowledgeIndexContract` checks it when an index has it.
- 11adc90: Form submission limits are now settings of the bot: `limits.formsPerVisitorPerMinute`, `formsPerIpPerMinute`, `formsPerVisitorPerDay` and `formsPerIpPerDay`, with the same defaults as before (5 a minute and 20 a day, per visitor and per IP). A site whose visitors share an address, such as an office or a school, or a test suite that sends from one machine, can raise the per-IP ones.
- 178cb6b: `askdare doctor` checks where handoffs go: an `onHandoff` transport may have `diagnose({ signal })`, as the stores do, and each bot that uses it shows up to three of its findings. `hubspotHandoff()` and `zendeskHandoff()` have one. Any function still works as `onHandoff`. New types in `./next`: `HandoffTransport` and `HandoffCheck`.
- 4b4a51f: Live chat (ADR-0044): after a handoff, a person from your team can write to the visitor in the same chat from their own tool, such as Slack with the new `@boldare/askdare-slack`, while the bot stays silent.
  
  ```ts
  defineBot({ id: 'support', /* … */ handoff: { live: true } });
  
  createChatHandler({ bots, liveChannel });
  ```
  
  **On the server**
  
  - **`handoff.live`** in `defineBot`: `true`, or `{ waitMinutes, idleMinutes, names, limits: { perMinute, perConversation } }` (defaults 10, 30, `false`, 10 and 200). A bot with `live` needs `liveChannel` in `createChatHandler`, checked when the route loads. A bot without `live` uses `onHandoff` when it is set, and the live channel's one-way post otherwise.
  - **`liveChannel`** in `createChatHandler` takes a `LiveChannel` (`open`, `send`, `close`, `receive`); new types `LiveChannel`, `LiveEvent` and `LiveEndReason` from `@boldare/askdare/next`, `LiveChatConfig` and `LiveChatLimits` from `@boldare/askdare`, and `memoryLiveChannel()` from `@boldare/askdare/testing` for tests. Its vendor calls `POST <basePath>/handoff/<name>`, which only the channel's `receive` authenticates; events are applied once each, after the response.
  - **New states** `waiting`, `live`, `ended` and `missed` in the `handoff` event, `POST /handoff`, `POST /forms` and the history; the history marks a person's messages `author: 'person'` (with `name` and `avatar` for a bot with `names: true`) and carries `notices` (`{ state, at, name? }`, the changes after a message).
  - **`POST /live`** reads the person's messages after a cursor and takes the visitor's message to the person, with no model call and its own limits. `POST /messages` answers `409` with the new error code `live_chat` while a person is asked or writing.
  - **The bot's input checks** (`onInput`, moderation) run on the visitor's messages to a person too, before they reach the team's tool or the conversation: a redacted message goes redacted, and a blocked one goes nowhere, with the explanation in the chat (`422`, `content_blocked`). A message is delivered although the visitor leaves the page during the check.
  - What both sides write in a live chat is part of what the bot's next turn reserves from the token budgets. A conversation's history now brings that reservation to three quarters of each daily budget at most, so a very long one can't refuse the bot's answers for good.
  - **Reads are bounded:** 60 a minute per visitor and 600 per IP address (30 busy chats behind one address), each a page or a few of the store, even with an unknown cursor.
  - The kill switch (`ASKDARE_DISABLED=true`) refuses the live channel's events too, with a `503`, so Slack sends them again.
  - Timeouts need no scheduler: they are applied whenever the state is read. The admin console shows a person's messages and the live states, and a live handoff counts once as sent.
  - A 0.8 client refuses a history page with one of the new states: update clients with the server.
  
  **In the chat window**, with no change to your code:
  
  - **The chat** reads `POST /live` while a person is asked or writing and the page is visible: every 3 seconds, every 15 after a minute without a reply, at once when the page shows again, and not after the chat ends, starts a new conversation or unmounts. The visitor's messages go to the person with no turn of the bot, one after another so they arrive in order. Files stay in the message field for the bot. A message on its way arrives although the visitor leaves the page (`keepalive`).
  - **Each change is a line in the conversation, where it happened:** "You asked to talk to a person from our team.", "Anna joined the chat." before the person's first reply, "Anna left the chat. The assistant is back." after the last message, or that nobody could join. Each is a small, muted line with its time, in the theme's colors, and a reload shows it once, in the same place. Names show only for a bot with `handoff.live.names`. `HandoffStatus` shows a one-way handoff's outcome only.
  - **Over each reply** is the person's name, or `handoff.person` ("Team"), and a face: their initials, a person icon without a name, or their picture when the live channel sends one (`avatar` on `LiveEvent`, an `https:` URL on a host the channel lists in `avatarOrigins`, only for a bot with `names`). The embed page allows those hosts in its `img-src` for such a bot. The picture loads with no referrer and gives way to the initials if it fails. A chat in your own page with its own Content Security Policy needs them in `img-src` too. Replies render through the answers' Markdown and sanitizer.
  - **The notice under the message field** says "You’re chatting with a person from our team." while a person writes, in place of the AI notice (yours too), with the privacy link and `data-state="live"`. The AI notice comes back when the chat ends. While nobody has joined, the field's placeholder says so. "Talk to a person" hides while a person is asked or writing.
  - **Screen readers** hear each reply and line once, in order, with who wrote it, and focus never moves.
  - **Events:** each of the person's replies is a `message.received` with `from: 'person'`, which the launcher's badge counts while the chat is closed.
  - **New in `@boldare/askdare/react`:** `MessageAuthor` (part `author`), `MessageNotices` (place it inside `MessageList`, after each message; parts `notice`, with `data-state`, and `notice-time`), the type `ChatNotice`, `data-author="person"` on `Message`, and `author`, `name`, `avatar` and `notices` on `useMessage()`.
  - **Nine new texts** in every built-in language: `handoff.asked`, `handoff.waiting`, `handoff.joined`, `handoff.joinedName`, `handoff.live`, `handoff.ended`, `handoff.endedName`, `handoff.missed` and `handoff.person`.
- 7620fda: Bots can run on [OpenRouter](https://openrouter.ai) instead of OpenAI: pass `provider: openRouter()` to `createChatHandler` and set `OPENROUTER_API_KEY`. `docs/providers.md` lists the models our live tests passed on, with the settings to copy: Claude Haiku 5.5, Claude Sonnet 5.6 and GLM 5.3.
  
  ```ts
  import { createChatHandler, openRouter } from '@boldare/askdare/next';
  
  export const { GET, POST, DELETE } = createChatHandler({
    bots: [support],
    conversations: postgresConversations(),
    provider: openRouter({ models: { 'vendor/model': { promptCache: true } } }),
  });
  ```
  
  - **Your own store:** OpenRouter keeps no conversations, so `conversations` must be a store that keeps items, such as `postgresConversations()`.
  - **Privacy:** by default, messages go only to upstream providers with zero data retention that don't train on them. `routing` relaxes it.
  - **Startup checks:** a bot that uses what only OpenAI has (vector stores, moderation, voice, web search, compaction, Flex) is refused with what to change. Attachments and `model.verbosity` are refused too (`model.reasoning.effort` works), and so are model IDs that bring their own tools or routing: `:online`, presets and `openrouter/…` routers.
  - **Costs:** `ChatUsageReport.costUsd` is what OpenRouter says it charged for a turn. It is absent on OpenAI.
  - **Errors:** a bad key, no credits, an unknown model and a conversation that is too long each get their own message, a guardrail that blocks a message ends the turn with `content_blocked` and the conversation goes on without that message, and `askdare doctor` checks the key, its credit limit and the model.
  
  Nothing changes for bots on OpenAI.
- 7620fda: Admin records keep what a model provider says it charged: `AdminTurnRecord.costUsd`, with `costPartial` when a model call of the turn may have been billed without saying so, and `AdminDayRow.costUsd`, their sum, with `costUncoveredTurns`, the number of turns it may miss a part of. All are optional and absent on OpenAI. `adminStoreContract` tests them, so an admin store of your own needs to keep both to pass it, and to treat an amount below 0 or above 1,000,000 as absent.
- 4b4a51f: Themes switched at runtime (ADR-0041): one bot can wear several looks, and a page switches between them, or between light and dark, while the conversation, the draft and an answer under way go on.
  
  - **In the bot:** a bot can list up to 8 more looks besides its own in `widget.themes`: a preset, a theme from `defineTheme`, or `{ theme, css }`, whose `css` replaces `widget.css` for that look. Names are 1 to 32 characters of `a-z`, `0-9` and `-`; `default` is the bot's own look. A look is visual only: texts, the avatar and the default color scheme stay the bot's.
  - **On the page:** `askdare('configure')` takes `theme` and `colorScheme`. `theme` is one of the bot's looks from `widget.themes`, or `'default'` for its own; `colorScheme` is `'auto'`, `'light'` or `'dark'`, for example from a site's own dark-mode switch. The launcher repaints at once, even before the chat is opened, a connected chat is asked to switch in place, keeping the conversation, and a chat opened later loads in that look. Each is applied on its own, so a call with only them keeps the greeting, starters and context set before. A name the bot doesn't list, or another scheme, logs a console warning and changes nothing, while the other of the two still applies. Nothing is stored: a page that remembers a visitor's choice calls `configure` on every load.
  - **In React:** `Theme` and `DefaultChat` take `theme`, one of the bot's looks by name (`widget.themes`) or `default`, and switch to it in place: the conversation, the draft and an answer under way go on. The look switches once its stylesheet has loaded, and until then the old look stays on screen while the chat keeps rendering. A name the bot doesn't list shows its own look and warns in development. For a bot with several looks, the theme root carries `data-ask-theme="<name>"`, and `useChat().bot.preset` and `bot.variants` describe the look on screen, so the default look's markup and your own components follow it. askdare's iframe and your own page in it (`EmbedRoot`) switch look and color scheme in place when the embedding page asks for them, with no reload: the scheme at once, the look once its stylesheet has loaded. A `theme` or `colorScheme` prop on `Theme` inside `EmbedRoot` wins over what the page asks for. New type: `ChatLook`, a look in `ChatConfig.themes`.
  - **Routes:** the chat route serves each look: `GET /theme/<bot>.css?theme=<name>` (both scopes, `404` for a name the bot doesn't list), the chat page with `?theme=<name>&scheme=<auto|light|dark>` (an unknown look shows the bot's own), and the redirect to a bot's `embedPath` forwards both. The configuration of a bot with looks lists them in `themes`, each with its preset, variants and stylesheet, and `widget.js` carries each look's launcher colors, about 66 bytes per look. A bot without `themes` behaves as before.
  
  The iframe's theme stylesheet now carries both color schemes, chosen by `data-ask-scheme` on `<html>`, so every bot's stylesheet changes once and cached copies are fetched again. Colors don't change. Inside a page, a bot with several looks keys each look's rules by `data-ask-theme`.
- 86e0e1e: During a web search the widget now says "Searching the web…" in the visitor's language, instead of "Using web_search…", the generic tool status with the tool's internal name. The text is the new `status.webSearch` key, in English, Polish and the five built-in locales (`cs`, `de`, `es`, `fr`, `it`); override it with `widget.texts` like any other. Other tools still show `status.tool`.

### Patch Changes

- 68cf30f: A visitor who closes the tab or changes the page while the chat loads no longer shows up as an `internal_error` in the server's log or in `onError`. Real failures are still reported.
- 07a12ab: Fixed: a conversation compacted with `limits.compactAt` often forgot what the visitor had said about themselves, such as their name or order number, most of all with a bot told to answer briefly. The compaction request now says what the summary must keep, for about 90 more input tokens per compaction. The summary is still the model's, so a detail can still get lost, and conversations compacted before the update keep their old summary.
- b3fafa0: Fixed: for bots that take one turn at a time per conversation (output checks, approval tools and live chat), the hold on the conversation could run out while an answer was still being written, so a second message sent then ran beside it. A turn is now held for its whole deadline. If the server dies during an answer, the visitor can write again after 6 minutes at most by default (twice `limits.turnTimeoutMs` plus a minute), instead of 3.
- b632d73: Escape or the close button pressed right after the chat opens now closes it. Before, it was lost while the chat was still connecting to the page, mostly on phones.
- d9496ce: `emailHandoff` marks what askdare didn't write. Every line of the model's summary, of each message and of a form field with more than one line now starts with `>`, so a visitor who types "Bot:" and an answer can't pass it off as the bot's. The contact details say that the visitor typed them and nobody verified them, unless they are only the signed-in user's own address. If your app reads the email's text with a script, check what it expects.
- f7c10d9: Markdown renders with `marked` 18.4.2 (from 18.4.1), which fixes how some lists, link definitions, emphasis, tables and raw HTML parse.
- d9496ce: A message can no longer reach the next user's conversation. When the user changed (`askdare('identify')`) while a request was on its way and its session was refused, the chat sent it again with the new user's session and conversation. Every request now goes out only as the person whose conversation it was made in, or not at all.
  
  - What a signed-in user typed, dictated or attached leaves the message field when they sign out or someone else signs in. An anonymous visitor who signs in keeps it.
  - A message sent while the user is changing stays in the field until it's known whose conversation it is.
  - The same holds for reply buttons, comments, forms, approvals and dictation, and a new conversation that ends late no longer blanks the next user's chat.
  - **When a user's token expires and the page doesn't call `identify`,** the chat no longer goes on anonymously. It keeps the user's conversation, draft and files, sends nothing, and shows the new text `error.signInExpired` ("Your sign-in has expired. Please reload the page."). A fresh token of the same user brings it back; another user's token, or `null`, switches as usual.
- 25bd345: Dependencies: `openai` ^7.77.0 (from ^7.72.0). askdare's own behavior doesn't change.

## 0.8.1

### Patch Changes

- 0dab595: On an item store (memory, Postgres), a turn no longer fails as "conversation busy" when a handoff or form note lands while the answer streams. `POST /handoff` and `POST /forms` append their note without waiting for the turn, so the turn's next append found the conversation at a newer version. The turn now reads what was appended since its last write and, when every item is a handoff or form note (or the form's values that follow one), keeps the note in its window and appends once more after it: history reads the visitor's message, the note, then the rest of the answer, with `handoff` and `forms` on the same answers as before. A visitor message or another turn's step in between still answers "conversation busy", and so does a note that lands right before the output of a call waiting for approval, where it would split the call from its output.
- 84d32b6: Dependencies: `jose` ^6.2.19 (from ^6.2.18) and `openai` ^7.71.0 (from ^7.65.0). Both are patch and minor releases; askdare's own behavior doesn't change.
- dbaf627: `askdare doctor` now warns in production about every store kept in memory, per instance, with the shared store to use instead: the turn log (resuming an answer works only on the instance that streamed it), `memoryConversations()`, `memoryFiles()` and `memoryAdminStore()`. Before, only in-memory rate limits had a warning, and the memory stores only wrote one to the logs when they started; those log warnings stay. The memory stores get a `diagnose()` for this, and the warnings are ordinary doctor checks, so an older CLI shows them too.
- 84cc596: `askdare eval` estimates a run closer to what it spends, so `--max-tokens` refuses the runs that wouldn't fit. Without a baseline, a turn now counts 8,000 tokens instead of 4,000 (what askdare's own docs bot spent per run at the 0.8 release), and a quarter of the cases are expected to fail and use every `--retries` re-run, which the estimate left out before. With a baseline nothing changes: each case's tokens per run, and re-runs for the cases that failed there. A refused run now prints the estimate's parts (the runs, the grader, the re-runs), so you can see whether fewer cases or a lower `--retries` would fit. Without a baseline, a run is now estimated at about two and a half times what 0.8.0 printed; if a CI job sets `--max-tokens` from the old estimate, raise it or record a baseline.
- babb415: `askdare eval`'s `facts` and `notSay` checks match a number only as a whole number. Before, they matched any substring, so a case expecting `€8` passed when the bot answered `€80` or `€8.50`, and `notSay: ["€7"]` failed on `€70`. Now a value that starts or ends with a digit doesn't match where the number in the answer goes on, with another digit or a decimal part. Text around numbers matches as before. A case that relied on the old behaviour, such as `€8` for an answer of `€8.00`, needs that form as an alternative, and it may fail in the next run and show as a regression against the baseline until you add it.
- e1e3ac5: A bot with a vector store (`knowledge: { vectorStoreId }`) shows sources again for an answer it wrote after calling another tool (one of yours or an MCP tool) following its search. OpenAI marks the cited documents only when the answer comes from the same model call as the search, so such answers came with no sources. askdare now lists the documents the message's searches returned, live and in history with either conversation store, and doesn't count them as cited in `askdare eval`. An answer whose own model call searched and cited nothing still shows none.
- 040ac35: Dependencies: `jose` ^6.3.0 (from ^6.2.19). The widget's built-in fonts (Geist, Plus Jakarta Sans, Atkinson Hyperlegible Next) come from their 5.3.1 releases.
- 3876043: A bot on its last step now answers when the visitor asks for a person or a form. With `handoff`, a form and a vector store, the last step allows only `file_search`, and current models searched the documents over and over until the output tokens ran out, so the visitor got no answer. That step's instructions now end with a rule: no function can be called now, write the answer, and say that the handover or the form can happen if the visitor asks again. Other steps keep their instructions as they were, for the prompt cache.
- 94e84da: Markdown renders with `marked` 18.4.1 (from 18.3.0), which fixes how some lists, emphasis, autolinks and raw HTML parse. `@boldare/askdare/react` may now be up to 35 KiB gzipped (from 34 KiB) and the admin console's Markdown chunk, loaded on first use, up to 15 KiB (from 14 KiB).
- e1cf4bb: Builds against `openai` 7.74, whose Responses input types gained an item the Conversations API doesn't take. Nothing changes at runtime.

## 0.8.0

### Minor Changes

- 71ad627: An `owner` deletes a conversation from the admin console, for a deletion request: its review has a **Delete** button that asks first, then deletes the conversation's admin records (turns, ratings with their comments, the transcript), the conversation in your conversation store and the files attached in it, in the same order as a visitor's own delete. Daily totals keep counting it. Other roles don't see the button, and the server answers `404` to them; an `owner` limited to some bots deletes only those bots' conversations. See "Deletion requests" in the admin docs.
- 5a6792c: The admin console has roles and a bot scope (ADR-0034). `admin.console.allow` also takes a map from each user to a role, `viewer`, `reviewer`, `developer` or `owner`, or to `{ role, bots }` to limit them to some bots:
  
  ```ts
  console: {
    allow: {
      user_1: 'owner',
      user_2: { role: 'reviewer', bots: ['support'] },
      user_3: 'viewer',
    },
  },
  ```
  
  A `viewer` sees the dashboard's daily totals only; a `reviewer` also the conversations, transcripts, comments and the bots' configuration; a `developer` also runs `doctor` and the playground; an `owner` also erases. A user limited to some bots sees only those bots' configuration, records and totals. askdare checks the role and the bots on every request, and the page hides what a role can't use; a refused request answers `404`. Changing a user's role or bots ends their sessions at their next request.
  
  Nothing changes on upgrade: a list such as `['user_1']` still works and makes each user a `developer` on every bot, everything the console allowed before, and `ADMIN_SECRET` signs in as an `owner`. An unknown role, `bots: []` or an unknown key in a user is a setup error on the console's first request.
  
  For add-on authors: `AdminDashboard` gains `roles`, the least role of each handler (an action it doesn't name needs `owner`), and `AdminDashboardRequest.store` is now the admin store's reads only (`days`, `conversations`, `ratings`, `transcript`), limited to the user's bots. The new `AdminRole` type is exported from `@boldare/askdare`, and `ChatHandlerAdminUser` from `@boldare/askdare/next`. Upgrade `@boldare/askdare-admin` with it: an older dashboard declares no roles, so only owners could use it.
- 932cd1c: `askdare eval --version <name>` runs your test cases against a prompt version of the bot, before you give it visitors. Repeat the flag for several versions, or pass `all` for every version of each bot:
  
  ```bash
  npx @boldare/askdare eval --version v1 --version shorter
  ```
  
  Without the flag, eval runs each bot's own version, never the experiment's split. Results and the baseline are kept per bot, version and case, so a baseline recorded for one version is never compared with a run of another; record one for a new version with `--update-baseline --version <name>`, which keeps the other versions' entries. With `--version`, the output names each case's version (`support@shorter`), gives each version's pass rate against its own baseline, and shows a case run in several versions on one line; JUnit has a suite per bot and version, and the JSON report has `version` on every result and a `summary.versions` list. A version or bot the app doesn't have stops the run before any case, with exit code `2` and the bot's versions listed. `onUsage` reports eval turns, and the grader's call, with the version that ran. The admin console's **Tests** view gets the playground's version picker, so a `developer` can run the cases against a draft version there too.
- 325a0f5: `npx @boldare/askdare eval`: regression tests for your bots' answers (ADR-0035). Write test cases (`evals/*.eval.json`), turn the endpoint on with `createChatHandler({ eval: {} })`, record a baseline with `--update-baseline` (3 runs of every case, committed as `evals/baseline.json`), then run `eval` after every change to instructions, documents, model or retrieval to see what regressed.
  
  - **The endpoint.** `eval` turns on `POST <basePath>/eval`, reachable only with an eval token minted from `CHAT_SECRET`; without it, `/eval` answers 404. A case runs through the chat's own turn path, as an anonymous visitor in the case's language. Eval turns count toward each bot's `dailyTokens` and skip the per-visitor limits, `onTranscript`, `onFeedback` and the admin store; handoffs and forms are recorded, never delivered; the conversation is deleted when the run ends.
  - **Case files** (format version 1) with a published JSON Schema, `@boldare/askdare/eval.schema.json`, and the types `EvalOptions`, `EvalFile`, `EvalCase` and `EvalExpect` from `@boldare/askdare/next`. Deterministic checks: `facts`, `cite` (by the knowledge path `kb sync` stores), the always-on `noInventedSources`, `notSay`, `handoff`, `form` and `tools`, with `grounded` as a warning.
  - **Graded checks** (`reference`, `declines`, `rubric`, `answerLanguage`) need `eval: { grader: { model } }`, a model the app chooses, in the form a bot's `model` takes. askdare names no model and has no default; a case with graded checks sent to an app without a grader is refused before any turn runs. One grader call per run of a case, only when the deterministic checks passed, with strict Structured Outputs and `store: false`; the answer and its cited passages reach the grader JSON-encoded inside the `untrusted_tool_result` wrapper, and the case's `notes` never do. Verdicts are pass or fail with a reason of at most 200 characters, or not graded with why. In 0.8 graded verdicts are reported and never fail a run. The grader's tokens count toward the bot's `dailyTokens` and reach `onUsage` as their own report.
  - **Regressions.** A case regresses when it passed every baseline run and fails every run now, after two re-runs (`--retries`). Fixes, new, changed, flaky and failing cases are listed, and the pass rate comes with a noise band measured from the baseline.
  - **Exit codes** for CI: `0` nothing regressed; `1` a regression, a failed `notSay` check, or (without a baseline, or with `--fail-on fail`) a case that fails every run; `2` the run couldn't run or finish (an invalid or draft case file, the app unreachable, a wrong `CHAT_SECRET`, the budget refused or spent, OpenAI out of credit).
  - **A token budget** per run (`--max-tokens`, default 1,000,000), estimated before the run starts. Reports: `--reporter pretty`, `junit=<file>` and `json=<file>` (a versioned report), combined as you like; answers appear only with `--answers`. Filter with `--bot`, `--case` and `--tag`; point at another app with `--url`, `--base-path` and `--env-file`.
  - **Cheaper runs:** `eval: { serviceTier: 'flex' }` runs eval turns and the grader on OpenAI's Flex tier, half the Standard price, slower, and only on the models OpenAI lists for Flex; a visitor's turn never runs at Flex. When Flex has no capacity, the CLI waits 15, 30, 60 and 120 seconds between tries of that case, then reports it as not run (exit code 2); it never resends at Standard prices. A project or model that refuses Flex fails the run with `bot_unavailable`, and the log names `eval.serviceTier`. The docs' "In CI" recommends running eval rarely: a `--tag smoke` subset on pull requests that change the bot, the full set by hand and before a release, each with its own `--max-tokens`, on an OpenAI project with a hard spend limit.
  - **In the admin console:** with the case files your route imports (`eval: { cases: [support] }`, from `import support from '@/evals/support.eval.json'`), a new **Tests** view lists each bot's cases and runs one or all of them through the same path, with the answer, its sources and tools beside every check's verdict and reason. It needs the `developer` role and the bot in scope; its runs count against the playground's limits and each bot's budgets. In a conversation's review, a 👎 answer shows the visitor's comment and, for a `reviewer` and up, **Draft a test case**: a case file built from the visitor's turns up to that answer, with email addresses, phone numbers, URLs with a query string and long numbers replaced by highlighted placeholders, an empty `expect` and `"draft": true`, to copy or download. Nothing is stored or sent. Both load on first use, so the console's page stays within its budget.
  - **`source`** on `ChatUsageReport` and on the tools' `ToolContext`: `'chat'`, `'console'` or `'eval'`, so cost tracking can tell eval turns apart and a tool with side effects can stub them outside the chat.
  
  See [Testing answers](https://askdare.vercel.app/docs/eval) and [Admin console, Tests](https://askdare.vercel.app/docs/admin#tests).
- 92e1ae6: Attachments in your own storage: `createChatHandler({ files: { store, retentionDays } })` puts visitors' images and PDFs in your file store, such as `s3Files()` from `@boldare/askdare-s3` or `memoryFiles()`, and every turn sends their bytes inline to OpenAI, so nothing is kept at OpenAI Files (ADR-0037). Needs a conversation store that keeps items; `openaiConversations()` is refused at startup. A new `attachments.maxPerConversation` (default 8) caps the files a conversation sends, files are deleted with their conversation and by `sweep()` after `retentionDays` (default 30), a file the store no longer has goes to the model as a placeholder, and `askdare doctor` runs the store's checks instead of a test upload to OpenAI. Without `files`, nothing changes.
  
  To write a file store of your own: `@boldare/askdare` exports the `FileStore` port's types (`FileStore`, `StoredFile`, `StoredFileInput`, `FileStoreCheck`) and `memoryFiles()`, an in-memory store for tests and local development that warns in production, and `@boldare/askdare/testing` adds `fileStoreContract`, the suite any file store can run:
  
  ```ts
  import { fileStoreContract } from '@boldare/askdare/testing';
  import { describe, expect, it } from 'vitest';
  
  fileStoreContract('myFiles', () => myFiles(), { describe, it, expect });
  ```
  
  See [Attachments, in your own storage](https://askdare.vercel.app/docs/attachments#in-your-own-storage) and "File store" in [Custom stores](https://askdare.vercel.app/docs/custom-store#file-store).
- e872465: `httpTool` calls one endpoint of your own API as a tool, in a few lines: `httpTool({ name, description, input, url: 'https://shop.example.com/api/orders/{orderId}', headers, response })`. The URL is a template fixed at startup; the model only fills its placeholders with validated values, each encoded so it stays in its path segment (a value with `/`, `\`, `%`, or `.` or `..` alone, fails the call), so it can't send the request to another host, port or path. Redirects aren't followed, headers come only from your server's `headers(context)`, and only a `2xx` JSON answer counts: the body is read up to `maxResponseBytes` (64 KB by default) and shaped by `response` before the model sees it, and any other answer reaches the model as its status code alone. A method other than `GET` needs `approval`: the visitor's approval with `{ summary }`, or `false` to run without it (see the approval changeset). See "Calling your own API with `httpTool`" in the tools docs.
  
  Remote calls (`httpTool` and MCP tools) have limits: `limits.remoteCalls: { perTurn: 5, perBotPerDay: 1_000, perVisitorPerDay: 100 }` (the defaults), named as `webSearch.limits` are, counted in your rate-limit store as each call starts. Past a limit the call fails and the model answers without it; when a bot's daily count runs out, `onError` hears it once a day. A `defineTool` that calls another server itself can say `kind: 'http'` to count the same way.
  
  Each tool call in `onUsage`'s `tools` now has `kind` (`function`, `http`, `mcp` or `web_search`) and, for `http`, the server's `status` code. Code that builds a `ChatToolCallReport` itself, such as a test fixture, needs `kind`.
- a147682: A bot can set its model's reasoning effort and verbosity next to the model ID (ADR-0036):
  
  ```ts
  defineBot({
    id: 'support',
    model: {
      id: process.env.ASKDARE_MODEL!,
      reasoning: { effort: 'low' },
      verbosity: 'low',
    },
    instructions: '…',
  });
  ```
  
  Every model call of the bot sends them: each step of a turn, the last one included, and compaction, so the prompt cache holds. The effort takes `none`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, and verbosity `low`, `medium` or `high`; a typo fails at startup with the field's path. Which values a model takes depends on the model: `npx @boldare/askdare doctor` sends the settings in its dry request and names a value the model rejects, and warns when the effort is `high` or above with `limits.maxOutputTokens` under 4,096. In production, a rejected setting answers `bot_unavailable`, logged as `model_setting_rejected` with the setting's name. The admin console shows the settings with the bot's configuration.
  
  Nothing changes on upgrade: a string `model` sends neither setting, as before, and askdare has no default for either. The new types `BotModel`, `ReasoningEffort` and `Verbosity` are exported from `@boldare/askdare`.
- 5ea7014: A bot can carry named versions of its instructions and split new conversations between them (ADR-0039):
  
  ```ts
  export const support = defineBot({
    id: 'support',
    model: process.env.ASKDARE_MODEL,
    instructions: supportV1,
    version: 'v1',
    versions: { shorter: { instructions: supportShorter } },
    experiment: { name: 'shorter-answers', split: { v1: 90, shorter: 10 } },
  });
  ```
  
  - **`version`** names the bot's own instructions; it is `default` when absent. Change the text, change the name.
  - **`versions`** maps other names to `{ instructions }`, a string or a function of the context, as `instructions`. A version replaces the instructions only; the model, tools, knowledge and everything else stay the bot's. At most 10 versions per bot, its own included.
  - **`experiment`** gives each version a share of new conversations: whole numbers that add up to 100. A visitor lands in the same version in every new conversation (by the pseudonym `onUsage` reports), and a conversation keeps its version for life, across sign-in and later changes to the split. Renaming the experiment re-buckets everyone; removing it is the off switch.
  
  `defineBot` checks the names (1-32 lowercase letters, digits or dashes, starting with a letter), that they are unique, and the split, so a bad one fails at startup. The visitor can neither choose nor see the version: it is sealed in the conversation's encrypted handles, and the protocol doesn't change.
  
  Every report says which version answered: `version` on `ChatUsageReport`, `ChatTranscriptReport`, `ChatFeedbackReport`, `ChatHandoffReport` and `ChatLeadReport`. The admin store records it too: `version` on `AdminTurnRecord`, `AdminRatingRecord`, `AdminTranscriptRecord` and `AdminCountEvent`, daily rows keyed by it, the version of a conversation's first turn on `AdminConversationSummary`, and `AdminRange.version` to filter by it (with a `bot`, since names are per bot). A record or row without a version, from a store written before this release, reads as `default`. `memoryAdminStore()`, `postgresAdminStore()` and `upstashAdminStore()` group and filter by version. `adminStoreContract` in `@boldare/askdare/testing` checks all of it, so a store of your own shows what it lacks: the daily rows kept apart per version, the `version` filter and its refusal without a `bot`, a conversation having its first turn's version, and a record without a version reading as `default`.
  
  A version removed from `versions` while conversations still use it answers them with the bot's own instructions, reports them under its name, and warns once per name. The admin console shows each version's instructions and share, its playground can run any version, and the review shows a conversation's version. `askdare doctor` lists each bot's versions and split and resolves every version's instructions. See the new prompt versions guide.
- 18e6611: A tool can wait for the visitor's approval before it runs. Give it `approval: { summary: (input) => '…' }` in `defineTool` or `httpTool`, and the chat shows the summary under the answer with **Approve** and **Decline**; the tool runs only after Approve, with the arguments the server stored when the model made the call. A decline, or a message written instead, tells the model the call wasn't approved, and it answers again. A card is valid for 10 minutes, and an answer shows one at most. See "Approving a call" in the tools docs.
  
  - `httpTool` takes the same `approval`; a method other than `GET` needs `{ summary }` or `false`, and is refused at startup with neither. The type of `approval` is exported as `ToolApproval` from `@boldare/askdare`.
  - React: the `ToolApproval` primitive (parts `tool-approval`, `approve`, `decline`, with `data-state`), shown in the default look and the script-tag widget, `ChatMessage.approval`, `actions.approve(handle, approve)`, and the texts `approval.approve`, `approval.decline`, `approval.approved`, `approval.declined`, `approval.expired` and `error.approvalAnswered` in every built-in language.
  - Protocol, additive in version 1: the `tool.approval` event, `approval` in the body of `POST /messages`, and `approval` on answers in `POST /history`. Older clients ignore them.
  - `askdare eval` ends a turn at the card without approving it, and its `tools` check counts the requested call.
- 6979228: Hooks for tools defined outside the app's code, which `@boldare/askdare-mcp` uses for an MCP server's tools (ADR-0038, decision 1). A `defineTool` may take `load(context)`, which runs before each turn and returns the definition the model sees in it (`LoadedTool`: a description, the arguments' JSON Schema, whether it fits strict mode, and the Zod schema that checks the arguments); a tool that loads none, fails or takes over 6 s sits the turn out. It may also take `diagnose(signal)`, whose `ToolCheck`s `askdare doctor` shows once per function, however many tools share it. A tool with `kind: 'mcp'` has its results wrapped as untrusted whatever `toolResults` says, and the rule for wrapped results joins the instructions. `LoadedTool`, `ToolCheck` and `ToolLoadContext` are exported from `@boldare/askdare`.
- e6eb63c: Web search, off by default, as a fallback after the documents (ADR-0038, decision 3).
  
  - **`webSearch` in `defineBot`** turns on OpenAI's hosted `web_search` tool: `when` (`'fallback'`, the default, or `'always'`), `allowedDomains`, `contextSize`, `liveAccess`, `country` and `limits` (`perTurn` 2, `perVisitorPerDay` 10, `perBotPerDay` 200). New types `WebSearchConfig` and `WebSearchLimits`. Without it a bot never searches the web.
  - **`fallback`** is enforced on bots with their own index: `web_search` is allowed only on the steps after a `search_knowledge` call of the turn returned no passages, with the tool list unchanged on every step, so the prompt cache holds. On vector-store bots it is a rule in the instructions. Without `knowledge`, `defineBot` refuses it.
  - **Citations** of web pages show in the answer's source list as links, through the same http(s) check as documents; searches show as `tool.status` events named `web_search`, and the queries never reach the browser. No protocol change.
  - **Cost:** 8,000 input tokens per allowed search are reserved before a turn and settled on real usage; `max_tool_calls` bounds each response; the daily counters take the tool out until midnight UTC when they run out. `ChatUsageReport` gets `webSearchCalls`, the searches OpenAI billed, and its `tools` list each search with `kind: 'web_search'`, never its query.
  - **`web_search`** is a reserved tool name. `askdare doctor` fails a bot with `webSearch` on OpenAI's regional endpoints without hosted tools (Australia, India, Japan, the UAE).
  
  See [Knowledge base](https://askdare.vercel.app/docs/knowledge-base#web-search-as-a-fallback).

### Patch Changes

- 98ac49f: A conversation kept at OpenAI (`openaiConversations()`, the default) whose attached file expired at OpenAI, 30 days after upload, now starts over instead of failing every later turn: OpenAI refuses each request that continues it, so the visitor sees "This conversation is no longer available." and the chat opens a new conversation, as for a deleted one. Before, every message got "The assistant is temporarily unavailable." A file attached in the turn itself that is already gone asks the visitor to attach it again. Conversations in your own store keep answering with a note in the file's place, as before. See [Attachments](https://askdare.vercel.app/docs/attachments#conversations-older-than-30-days).
- a6ed242: A conversation in your own conversation store (`memoryConversations()`, `postgresConversations()`) keeps answering after one of its attachments expired at OpenAI, 30 days after upload. When OpenAI answers that a replayed file is gone, the turn is sent again once with a short note in the file's place, such as `[An attached PDF is no longer available.]`, and compaction does the same. Before, every later turn of that conversation failed. The stored conversation doesn't change. See [Attachments](https://github.com/boldare/askdare/blob/main/docs/attachments.md#conversations-older-than-30-days).
- 0c790cc: `askdare eval` with `eval: { serviceTier: 'flex' }` now waits when OpenAI's Flex tier has no capacity, as documented, instead of stopping the whole run as if OpenAI were down. OpenAI reports it inside the answer's stream, with the code `flex_unavailable` and no HTTP status, which askdare didn't recognize; the case is now retried after 15, 30, 60 and 120 seconds and reported as not run if Flex stays unavailable.
- c305b56: Attachments reserve what the model really reads. Images are now sent with detail `high`, which caps them at 2,500 patches, and reserve 3,100 tokens instead of 1,500: with `auto`, the newest models read an image at full size, so a photo from the widget cost 3,687 tokens and a large image from an API client over 14,000. PDF pages reserve 4,000 tokens instead of 2,000, since a Letter or A4 page with a picture costs up to 3,841 on GPT-5.6 and later. To keep the longest PDF within the default `dailyTokensPerIp`, the default `attachments.maxPdfPages` is now 40 instead of 50. In a conversation kept in an item store, such as `postgresConversations()`, the first turn after the upgrade reads a history with images uncached once, since they are now sent differently. Measured on 2026-11-30; see [what a file costs](https://github.com/boldare/askdare/blob/main/docs/attachments.md#what-a-file-costs).
- Answers render Markdown faster and more correctly: the bundled `marked` is updated to 18.3.0. It removes two cases where lexing took quadratic time, both reachable from model output while it streams (many adjacent inline links, and a long run of characters before `@` in a GFM autolink), and fixes indented code after a list paragraph, tabs after a closing code fence and entities in image alt text. `@boldare/askdare/react` grows by about 0.7 KB gzipped and stays within its budget.
- 0abdf89: `@boldare/askdare/react` is smaller, with the same behavior: about 1.2 KB less gzipped for the whole entry and 550 bytes less for a page that uses only `Root` and `useChat`. The chat checks what the server sends with smaller code, and the bundled Markdown lexer leaves out marked's rules that askdare never turns on (pedantic, line breaks, and the non-GFM rules that GFM replaces).

## 0.7.1

### Patch Changes

- 1af42e5: The `openai` dependency is updated to 7.65.0 (from 7.62.0). Nothing changes in how askdare calls the API.
- 4cdf910: The admin console's playground now offers a bot's `handoff` and `show_form` tools, as the chat does. A handoff shows what `onHandoff` would have received instead of calling it, a form the bot shows appears read-only (forms are sent from the chat), and neither reaches `onHandoff` or `onLead`. The admin store counts playground handoffs as the console's.

## 0.7.0

### Minor Changes

- 16d0e6a: The admin console has askdare's own look: the site's palette and Plus Jakarta Sans (served by the chat route itself), light and dark, from a 360 px phone up, with keyboard focus and screen reader landmarks checked against WCAG 2.2 AA.
  
  - **Bots:** one bot at a time, picked from a list, with its key facts at the top, its instructions, and its settings in sections you open. Fields the configuration gains later show up in their own section.
  - **Doctor:** shows each bot's checks as soon as it is checked, with progress, and the store checks once instead of under every bot.
  - **Playground:** answers render as the chat renders them, through its sanitized Markdown (no raw HTML, safe links only, no images), with their sources, tools, suggested replies and the bot's greeting and starters.
  - **Conversations:** filters for visitors or the playground and for 👎 ratings, more pages, and a review beside the list that renders answers the same way and shows where a handoff or a form happened.
  - **Sign-in:** clearer messages for a wrong secret, a sign-in link that didn't work, too many attempts and an ended session, without saying anything about the secret.
  
  The console's Content Security Policy adds `font-src 'self'` for the font. The Markdown renderer loads only when the first answer shows, so the page itself stays within the console's 30 KB budget.
- 6a5145f: Adds admin (ADR-0016, ADR-0032): an `AdminStore` for usage, ratings and transcripts, the `admin` option of `createChatHandler`, and a console at `<basePath>/admin`. With `@boldare/askdare-admin` the console also shows a dashboard.
  
  - **The `AdminStore` port** holds per-turn usage, ratings, optional transcripts, and daily counts of handoffs and leads (counts only, never their values), with fixed queries bounded by a day range of at most 400 days and pages of at most 100. Use `postgresAdminStore()` from `@boldare/askdare-postgres` or `upstashAdminStore()` from `@boldare/askdare-upstash`; `memoryAdminStore()` keeps records in memory for tests and warns in production. Store authors run `adminStoreContract` from `@boldare/askdare/testing`.
  - **`admin.store`:** askdare writes each turn's counters, every rating and, with `admin.transcripts: true`, each turn's text to the store itself, after the response and next to your hooks. A failed write goes to `onError` by its error's class name and never fails the turn. Answers can be rated with an admin store even without `onFeedback`. `admin.retentionDays` (1 to 400, default 30) is the one place retention is set: askdare passes it to the store with every write, so a store that expires records on its own never does it sooner.
  - **Delete and sweep reach the store.** `DELETE /conversation` deletes the conversation's admin records first, then the conversation, then its files. The handlers now include `sweep({ idleDays?, limit?, signal? })`, which deletes idle conversations with their files and records, then records older than `admin.retentionDays`, and answers `{ conversations, files, records, more }`. Call it from your own cron route instead of deleting files with the `openai` SDK. `askdare doctor` warns when records older than the retention remain.
  - **`admin.console`:** a console at `<basePath>/admin`, off by default. Owners sign in with `ADMIN_SECRET` (at least 32 characters, different from `CHAT_SECRET` and `IDENTITY_SECRET`) or with an identity token whose `sub` is in `admin.console.allow` (audience `askdare:admin`, at most 10 minutes long, passed as `#identity=<jwt>`). Both are checked on the console's first request, not when the route module loads, so `next build` passes without the secret. The console shows each bot's resolved configuration from a fixed list of fields, runs `doctor`, has a playground whose turns count against the bot's limits and reach `onUsage` and the store marked `console`, lists stored conversations for review, and plugs in `admin.console.dashboard` (the `AdminDashboard` type) from `@boldare/askdare-admin`. Sessions last 15 minutes and live in memory only; sign-ins are limited to 5 a minute per IP and 20 an hour; the browser never gets a raw conversation ID. The console is loaded only when it is on, and costs the loader, the React entry and the chat app nothing.
  
  The guide is `docs/admin.md`.
- 6a5145f: The widget, the chat inside a page and the headless React API show handoffs (ADR-0030) and forms (ADR-0031), with no code on your site.
  
  - **Default look.** A "Talk to a person" button in the chat's header, for a bot with `handoff` and its button on, shown once there is an answer. Under the answer, "Connecting you with a person…" and then the outcome, or the handoff's form. A bot's forms render under the answer they belong to, with a visible label per field, optional fields marked, errors next to their fields, and the form's `done` text (or the handoff's outcome, naming the email address the visitor gave) once it is sent. Every text is plain text.
  - **New primitives** in `@boldare/askdare/react`: `HandoffButton` (part `handoff`), `HandoffStatus` (part `handoff-status`, with `data-state`) and `Form` (parts `form`, `form-title`, `form-field`, `form-optional`, `form-error`, `form-submit` and `form-done`). `Form` checks the values by hand before sending, as the server does, ties each error to its field with `aria-describedby` and focuses the first; once sent, focus moves to its outcome.
  - **Headless.** An answer's `handoff` holds where a handoff stands (`requested`, then `sent`, `saved`, `unavailable`, `failed` or `limited`), and its `forms` the forms shown under it, each `open`, `submitting`, `sent` or `expired`, with the server's error key per refused field; both come from the stream and from the history. `actions.handoff()` asks for a person from the latest answer, and `actions.submitForm(handle, values)` sends a form. `useChat().bot.forms` and `ChatConfig.forms` hold the bot's forms in the visitor's language and follow a language switch. The types `MessageForm`, `ChatForm`, `ChatFormField`, `ChatFormOption`, `FormFieldType`, `FormPurpose` and `HandoffState` are exported.
  - **Texts** in every built-in language: `handoff.*`, `form.*` and `error.form.*`.
  - **Accessibility.** axe runs on the new gallery states (`handoff`, `form`, `form-errors`) in every theme; `docs/accessibility.md` covers forms (WCAG 1.3.5, 3.3.1, 3.3.2, 3.3.3, 3.3.7).
- 6a5145f: Adds handoff to a person (ADR-0030) and forms with leads (ADR-0031) to bots and the chat route. Handoff is one-way: askdare delivers the request to your webhook or mailbox, and a person answers the visitor by email.
  
  - **`defineForm`** declares a form a bot can show in the chat, from a closed set of fields: `text`, `email`, `phone`, `select`, `textarea` and `consent`. Labels, titles and the optional `submit` and `done` take a string or a map by language. The form is checked at startup (names, at most 8 fields, lengths of texts and values, 2 to 10 options) and throws with every reason. Its `description` is for the model only, and `model: false` keeps a form for a handoff. Each field's `toModel` is off by default, so the model learns only that the form was sent.
  - **`defineBot({ handoff, forms })`.** `handoff: true` or `{ model, button, form, available, content, limits }`: the model may call the reserved `handoff` tool (a reason from a fixed list and, with `content: 'summary'` or `'transcript'`, a short summary), and the visitor's "Talk to a person" button calls the new `POST /handoff`. When `available()` says nobody is there, the handoff's form takes a message instead. `forms` takes up to 10 forms; those the model may show add the reserved `show_form` tool. `handoff` and `show_form` are refused as names of the bot's own tools. The public configuration gets `forms` in the visitor's language and `handoff: true` when the bot shows the button, never a form's description, `model` or `toModel`, nor the rest of the handoff settings.
  - **`createChatHandler({ onHandoff, onLead })`.** `onHandoff` is awaited with a 10-second deadline and decides the state the visitor sees: `sent`, `saved`, `unavailable`, `failed` or `limited`. `onLead` gets each sent form's validated values after the response; a message left through the handoff's form is awaited like `onHandoff`, since its outcome is what the visitor sees. The handler refuses to start when a bot turns handoff on without `onHandoff`, or offers forms to the model without `onLead`; `askdare doctor` confirms both.
  - **Two transports for `onHandoff`** in `@boldare/askdare/next`:
    - `webhookHandoff({ url, secret, timeoutMs?, headers? })` posts the `ChatHandoffReport` as JSON, signed with Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`), so any Standard Webhooks verifier accepts it. It sends over https only (plain http just for localhost outside production), follows no redirects, gives each attempt 4 seconds by default and retries a network error, timeout, `408`, `429` or `5xx` once after 500 ms, within the handoff's ten seconds.
    - `emailHandoff({ to, from, send })` formats the report as a plain-text email and passes it to your own `send` function (Resend, Postmark, SES, nodemailer…). The visitor's email becomes `replyTo`; the subject holds only fixed text, the bot and the reason.
  
    Both throw when the request was not delivered, and their errors never quote the report or the receiver's answer.
  - **`POST /forms`** validates a submission against the form's definition and answers `{ state: 'sent' }` (with `handoff` for a handoff's form), `400` with an error key per field and never a value, `409` once it was sent, `404` for a handle of another visitor, conversation or bot. Submissions are limited to 5 a minute and 20 a day per visitor and per IP.
  - **Handoff limits.** By default 1 per conversation, 3 per visitor and per IP a day, and 100 per bot a day; `onError` hears once a day when a bot runs out. The `handoff` tool isn't offered once the conversation used its handoffs, a turn hands off and shows a form once at most, and neither tool is offered on a turn's last step.
  - **The conversation and its history.** A handoff from the button and every sent form leave a fixed developer note without content; fields marked `toModel` follow as a user message. `POST /history` gives answers their `handoff` state and `forms`, with a fresh handle for each open form.
  - **No values in logs.** askdare stores and logs no form values; a failing `onHandoff`, `onLead` or `available` reaches `onError` by its error's class name only. With an admin store, handoffs are counted by final state and leads once handed to `onLead` (ADR-0032).
  - **The protocol** grows additively in version 1 ([protocol](https://askdare.vercel.app/docs/protocol#handoff)): the `handoff` and `form` events, `handoff` and `forms` on answers in `POST /history`, `POST /handoff` and `POST /forms`, and `forms` and `handoff` in a bot's public configuration. Clients from 0.6 ignore the new events and fields.
  
  The guides are `docs/handoff.md` and `docs/forms.md`.
- c5b0d70: Adds a greeting next to the closed launcher and an unread badge on it, both drawn by the loader (ADR-0033).
  
  - **`widget.launcherGreeting`** (`true` or `{ delaySeconds }`, default off) shows a short greeting next to the closed launcher after the delay (5 seconds by default). The text is `texts['launcher.greeting']`; the default says it is an AI assistant, and your own should too. Clicking it opens the chat; × and Escape dismiss it and focus the launcher. It never takes focus and isn't a live region. It shows only with askdare's own launcher, only if the chat hasn't been opened on the page, and only once per browser session: dismissing it or opening the chat writes `askdare:<bot>:greeted` to `sessionStorage` on your site. Nothing is written when it only shows, and with storage blocked it doesn't show. `data-greeting="off"` on the script tag turns it off for a page. Style it with `::part(greeting)`.
  - **Two new events** for `askdare('on')`: `greeting.shown` and `greeting.dismissed`.
  - **The unread badge:** answers that arrive while the chat is closed are counted on the launcher (`9+` above nine), and opening the chat clears the count. The launcher's name gains `launcher.unread` ("new messages"). Restyle the badge with `::part(launcher)::after`.
  - **Texts** `launcher.greeting`, `launcher.dismiss` and `launcher.unread`, in every built-in language.
  - **Size.** The loader's styles are now minified at build time, and the server always inlines a launcher look, which pays for most of this: the loader (`widget.js`) is 5,284 B gzipped, up from 5,052 B in 0.6 (budget 5,632 B). A bot without a greeting ships none of its texts.

### Patch Changes

- 6a5145f: The launcher now appears on pages that enforce Trusted Types (`require-trusted-types-for 'script'`): its icons are built as SVG nodes instead of from HTML.
- 91c2e87: An answer shows one form at most, a handoff's contact form included: when the model calls `handoff` and `show_form` in the same answer, the handoff's form is shown and `show_form` is refused, instead of drawing two forms under one answer. The admin console's configuration view now shows each bot's handoff settings (whether the model and the button can ask, its form, whether an availability check is set, `content` and limits), its forms (names, whether the model may show them, and each field's type, `required` and `toModel`) and the launcher greeting's delay.
- 6a5145f: "Reconnecting…" now goes away as soon as a dropped answer is resumed, instead of staying until its next text or status.

## 0.6.1

### Patch Changes

- e2a87b5: `askdare doctor` now keeps its 10-second limit for the OpenAI conversation store check: a request that hangs ends with "The OpenAI API did not answer in time", instead of waiting for the OpenAI client's own 20-second timeout.
- 31e982f: `POST /history` gives a rating handle only to the answers the stream rated: each turn's final answer, and not one that `onOutput` replaced. A replaced answer could be rated after a reload, though not while it streamed.
- 1a451cb: `POST /resume` hands out a resume token for the session that resumes, in place of the one the answer logged. A visitor who signed in while an answer streamed, and whose stream then dropped, no longer gets the anonymous token back, which would have kept the conversation readable on that browser after sign-out.
- 8913670: A visitor who signs in or out while an answer streams keeps the conversation the sign-in or sign-out gave them: the chat no longer stores the resume token the answer's stream ends with, which was issued for the previous identity, in the new one's place. Together with the 0.6.x fix to `POST /resume`, an anonymous resume token no longer outlives the sign-in on that browser.

## 0.6.0

### Minor Changes

- 6580516: Fixes from the review of 0.6's public API:
  
  - **`askdare doctor`** creates and deletes a test conversation at OpenAI only for apps whose conversations OpenAI keeps: the check is now `openaiConversations().diagnose()`, run once per app instead of once per bot. With a store that keeps the items, such as `postgresConversations()`, nothing of yours calls the Conversations API, which isn't eligible for Zero Data Retention.
  - **Signing in or out while an answer streams** (`askdare('identify')`, or `Root`'s `identity`) now stops that answer in the chat, as stopping the chat does. The server still finishes it in the previous person's conversation. Before, the rest of the answer appeared in the next person's chat (from their own history, so nothing crossed between users).
  - **The widget is about 3 KB smaller** (gzipped): its iframe app now ships only marked's lexer, as `@boldare/askdare/react` does since this release.
- 5a837ba: `limits.compactAt` compacts long conversations kept in your own store, such as `@boldare/askdare-postgres` (ADR-0029). It is off unless you set it, between 20,000 and 272,000 tokens.
  
  - Once a turn's last model call reads that many input tokens, askdare sends OpenAI one request after the turn, in the background, and stores the encrypted summary it returns with the conversation. The next turns replay from the summary instead of from the start, so they cost less and use less of the token budgets. In spike S9, 50 turns cost 27–56 % less, and three to four times fewer budget tokens.
  - The visitor never waits for it. It reads the prompt cache the turn just wrote, is charged to the same budgets, and reaches `onUsage` as its own `compaction` entry (new type `ChatCompactionReport` in `@boldare/askdare/next`).
  - Nothing stored is changed or removed: history, paging and deletion work as before. A visitor who writes again while it runs drops it, and a later turn tries again. When the summaries leave too large a floor, a conversation stops compacting.
  - `openaiConversations()`, the default, never compacts. `createChatHandler` warns at startup when a bot sets `compactAt` with it.
  - The `ConversationStore` port gains `kind: 'compaction'` on `native` items and a `model` option on `context()`, where the replay window starts at the latest compaction item (new type `CompactionModel`). `conversationStoreContract` tests it. A custom store that ignores the option still works, but reads the whole conversation on every turn.
  - `@boldare/askdare-postgres`: `context()` starts at the latest compaction item, found in SQL. No migration.
  
  See [Configuration](https://github.com/boldare/askdare/blob/main/docs/configuration.md#compaction), [Costs](https://github.com/boldare/askdare/blob/main/docs/costs.md#long-conversations-and-compaction) and [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#with-your-own-conversation-store).
- c8e4269: Conversations now go through a `ConversationStore` port (ADR-0024). Nothing changes for apps that don't set it: the default, `openaiConversations()`, keeps conversations at OpenAI as before.
  
  - `createChatHandler({ conversations })` chooses the store, on the server only. `openaiConversations({ apiKey? })` is exported from `@boldare/askdare/next`; without `apiKey` it reads `OPENAI_API_KEY`.
  - `@boldare/askdare` exports the port and its types (`ConversationStore`, `ConversationOwner`, `ConversationInfo`, `ConversationContext`, `ConversationPage`, `ConversationStoreCheck`, `StoredItem`, `StoredPart`, `StoredCitation`, `PositionedItem`), `VersionConflictError`, and `memoryConversations()`, an in-memory store for tests and local development.
  - The new subpath `@boldare/askdare/testing` exports the contract suites `conversationStoreContract` and `rateLimitStoreContract`. They take your test runner's `describe`, `it` and `expect`, so they work with Vitest or Jest.
  - The server now checks that a resumed conversation belongs to the bot and the visitor named in the resume token, as the store records them. A conversation that doesn't is answered like one that no longer exists. With the default store this costs one extra request to OpenAI for each message in an existing conversation and each deletion; the history load makes it alongside its own. Conversations created by earlier versions keep working.
  - New conversations at OpenAI carry the metadata `askdare_owner` (`visitor:<id>` or `user:<key>`) instead of `askdare_visitor`.
- 225577a: Visitors who come back to a long conversation can now scroll up to read all of it, in the widget, in the chat inside a page and with the headless API. The chat still opens on the latest page of the conversation, and loads older pages one at a time from the cursor that `POST /history` returns.
  
  - **The default look** shows a "Show earlier messages" button at the top of the conversation. It loads as the visitor scrolls up to it, and works as a button from the keyboard. The older messages go in above without moving what the visitor was reading, and screen readers hear "Earlier messages loaded." Focus stays on the button, in view; once the start is reached and the button goes away, the oldest message takes focus.
  - **Headless:** `state.earlier` (`'more'`, `'loading'` or `'none'`, new type `Earlier`) and the action `loadEarlier()`. The new primitive `LoadEarlier` renders the button (part `load-earlier`, with `data-loading` while a page loads). `Messages` keeps the visitor's place whatever control loads older messages.
  - **New texts:** `history.earlier`, `history.loading`, `history.loaded` and `error.earlier`, in every built-in language.
  - A page that fails to load shows `error.earlier` and can be tried again. A cursor the server refuses ends paging until the chat reloads. Starting over or signing in drops the cursor.
  
  See [React: Long conversations](https://github.com/boldare/askdare/blob/main/docs/react.md#long-conversations).
- 87c0d04: `POST /history` now pages back through a whole conversation instead of stopping at its latest 100 items (ADR-0024, decision 7). It answers one page of whole turns, newest page first, and a `before` cursor when older messages exist; sending that cursor back as `before` reads the page before. A turn is never split between pages, so each answer keeps its cards, its rating handle and, under output checks, its verdict. Only the latest page carries reply options. This works with `openaiConversations()` and with stores that keep the items, such as `postgresConversations()`.
  
  The cursor is opaque and bound to its conversation: one from another conversation, forged or expired answers `400`. It is additive within protocol version 1: clients that send no cursor get the latest page, as before. The widget, the chat inside a page and the headless API load older pages as the visitor scrolls up.
  
  Custom conversation stores: `page()` must return the same items for the same `before` and `limit`, honour a `limit` of up to 200, and keep `before` within 1,024 characters (see [Custom stores](https://github.com/boldare/askdare/blob/main/docs/custom-store.md)).
- e2386f1: `askdare kb sync` can now sync a knowledge folder into your own index in Postgres instead of an OpenAI vector store (ADR-0025). `kb sync <folder> --index <id>` builds `pgvectorIndex` from `@boldare/askdare-postgres` (install it in the app) with `DATABASE_URL`, and embeds with OpenAI using `OPENAI_API_KEY`.
  
  - The embedding model and vector size are required: `--embedding-model` and `--dimensions`, or `ASKDARE_EMBEDDING_MODEL` and `ASKDARE_EMBEDDING_DIMENSIONS`. There is no default model. Use the same ones as the bot's `openaiEmbedder`; another model or size makes the next sync embed everything again.
  - The sync is incremental. An unchanged file is skipped, an edited file re-embeds only its changed chunks, and a renamed file with a title from front matter or `askdare.kb.json` re-embeds nothing. The report lists added, changed, removed and unchanged documents, and the chunks and tokens embedded or reused.
  - The index reads `.md`, `.markdown`, `.mdx`, `.txt`, `.html` and `.htm`. Other files, PDFs and `.json` included, are skipped with a warning. The vector-store path still takes them.
  - `--dry-run --index` reads and chunks the folder without a database or a key.
  
  The vector-store path is unchanged, except that it now reads front matter with the same parser as the index. A closing `---` must now end its line.
- 64af8bb: `createChatHandler({ onTranscript })` hands you each finished turn, so you can keep your own transcripts with any conversation store (ADR-0016). It is off unless you set it, and it is the only hook that receives message content.
  
  - It gets what the visitor sent, after `onInput` (a redacted message arrives redacted), and the answer they saw, after output checks: the replacement of a replaced answer, nothing of a withheld one. With it come the answer's sources, the number of attached files, the end reason, the output check's verdict, and the identifiers `onFeedback` gets: the bot, the visitor's pseudonym, the signed-in user and the raw conversation and answer IDs. Never instructions, page context, file names, tool calls or their results.
  - It runs after the answer has streamed and the conversation is free for the next message, kept alive with Next.js `after`. It isn't called for blocked messages or for turns that failed before their answer finished.
  - Nothing it throws reaches the chat. `onError` receives an `internal_error` that names only the error's class, never its message, so a failed database write can't put the visitor's text in your logs.
  - New types `ChatTranscriptReport` and `ChatTranscriptCitation` in `@boldare/askdare/next`. See [Configuration](https://github.com/boldare/askdare/blob/main/docs/configuration.md#ontranscript) and [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#transcripts).
- ff7c762: When a visitor's connection drops in the middle of an answer, the chat now carries on with the rest of it instead of showing an error, in the widget, in the chat inside a page and with the headless API.
  
  - **How:** a stream that ends before the answer did is resumed with `POST /resume`, after the last event the chat received, so no text is shown twice. It tries after half a second, then 2 and 8 seconds while nothing new comes, and at most ten times for one answer. Meanwhile the status says "Reconnecting…", which screen readers hear politely.
  - **When it can't be resumed** (the server no longer has the answer's events, as with the default in-memory log on another instance, or the attempts ran out), the chat reloads the latest page of the conversation and shows the finished answer from there. Older pages already shown stay. Only when the answer isn't stored yet does the chat show "Connection problem. Please try again." as before.
  - **Headless:** `state.activity` is `status.reconnecting` while an answer resumes. `message.received` fires once per answer, as `completed` when it was resumed or taken from the history.
  - **New text:** `status.reconnecting`, in every built-in language.
  - **Smaller React bundles:** a page that uses `Root` and `useChat` without `Markdown` no longer bundles the Markdown renderer (about 1.2 KB gzipped less), and `@boldare/askdare/react` no longer ships the parts of marked it never used, only its lexer (about 3 KB gzipped less). Answers render as before.
  
  Resuming across instances needs a shared turn log, such as `upstashTurnLog()`. See [Configuration: `resume`](https://github.com/boldare/askdare/blob/main/docs/configuration.md#resume) and [Troubleshooting](https://github.com/boldare/askdare/blob/main/docs/troubleshooting.md#the-chat-reconnects-in-the-middle-of-an-answer).
- e903330: A bot can answer from its own knowledge index (ADR-0025): `defineBot({ knowledge: { index, maxResults? } })`, next to `knowledge: { vectorStoreId }`. A bot has one or the other; bots with a vector store work as before.
  
  - **The `search_knowledge` tool.** With an index, the model searches it through a built-in, strict function tool with one argument, the query, within the bot's step limit. The name is reserved: `defineBot` refuses a tool called `search_knowledge`. The widget shows "Searching…" while it runs, as for file search.
  - **Citations look the same as file search's.** Results reach the model with source IDs, and the model cites them as `[k0123456789ab]`. While the answer streams, askdare rewrites them into the usual `[n]` markers and `citation` events, with the document's title and http(s) link only. IDs are stable across turns, so a passage found in an earlier turn is looked up in the index and still cites. Made-up or removed IDs are dropped and counted in a warning, never logged with text. No protocol change.
  - **Untrusted results.** Search results always reach the model inside the untrusted wrapper (ADR-0019), whatever `toolResults` says, and the retrieval rule joins the instructions.
  - **History.** Item stores keep the citations with the answer's text, so a reload shows the same markers. With `openaiConversations()`, history looks the stored markers up in the index.
  - **`askdare doctor`** reports the index's checks: the database, pgvector, whether it is synced, and whether its embedder matches the bot's.
  
  New exports:
  
  - `@boldare/askdare`: `openaiEmbedder` (with `OpenAIEmbedderOptions`); the knowledge port types `KnowledgeIndex`, `Embedder`, `Embeddings`, `KnowledgeDocument`, `KnowledgeChunk`, `Passage`, `SyncReport`, `SearchOptions`, `KnowledgeCallOptions` and `KnowledgeCheck`; and, for index adapters, `checkKnowledgeDocuments` and `embeddingInput`. `KnowledgeConfig` is now a union of the two shapes.
  - `@boldare/askdare/testing`: `knowledgeIndexContract(name, open, { describe, it, expect, dimensions? })`, with `OpenKnowledgeIndex` and `KnowledgeIndexContractOptions`, and the fixtures `fakeEmbedder` and `knowledgeDocument`. `ContractExpect` now also needs `toHaveLength` and `toBeGreaterThan`, which Vitest's and Jest's `expect` have.
  
  `@boldare/askdare-postgres` imports the port and the adapter helpers from `@boldare/askdare` instead of bundling copies, so it needs the `@boldare/askdare` version that exports them.
- 1107680: Conversation stores that keep the items themselves now work: `createChatHandler({ conversations: memoryConversations() })` no longer refuses one, and `postgresConversations()` from `@boldare/askdare-postgres` plugs in the same way (ADR-0024).
  
  - With such an item store, each turn replays the stored conversation to OpenAI with `store: false` and appends everything it produces to your store. Nothing of the conversation stays at OpenAI beyond its 30-day abuse monitoring of requests, so organisations with Zero Data Retention can use askdare. Attached files are still uploaded to OpenAI.
  - Requests are larger, since they carry the whole conversation, the model's encrypted reasoning included; spike S7 measured the same cost, as the replay is read from the prompt cache. Reasoning is replayed only to the model family that wrote it.
  - A crash loses at most the model call in flight, and never leaves a tool call without its output. Of two turns started on the same conversation at once, one ends with `rate_limited` ("The previous answer in this conversation is still on its way").
  - History (`POST /history`) reads item stores too, with citations, reply options and tool cards. Answers are rated by their ID in your store.
  - The default, `openaiConversations()`, works as before.
- 94ed842: A visitor whose connection drops in the middle of an answer no longer loses it: the server keeps the answer's events for a few minutes, and a client can continue from the last one it received with the new `POST /resume` (ADR-0027). The widget, the chat inside a page and the headless API use it.
  
  - Every event frame of `POST /messages` now carries an SSE `id:`, the event's sequence number in its turn. `POST /resume` takes `{ botId, resumeToken, messageId, after }` and streams the events after `after`, then the live ones, until `message.end` or `error`, each once. An answer that is unknown, expired or not the visitor's answers `404`. Additive within protocol version 1; see [Protocol](https://github.com/boldare/askdare/blob/main/docs/protocol.md#resuming-an-answer).
  - `createChatHandler({ resume: { log } })` chooses where answers' events are kept. The default, `memoryTurnLog()`, keeps them per instance, so a reconnect to another instance reloads the conversation instead. With several instances, use `upstashTurnLog()` from `@boldare/askdare-upstash`. New exports: `memoryTurnLog`, `MemoryTurnLog`, `MemoryTurnLogOptions`, `TurnEventLog` and `TurnEvent` from `@boldare/askdare`, `ChatHandlerResumeOptions` from `@boldare/askdare/next`, and `turnEventLogContract(name, create, { describe, it, expect, ttlMs?, elapse? })` with `TurnEventLogContractOptions` from `@boldare/askdare/testing`, to test your own log.
  - Privacy: the log holds the text of answers being written, under an HMAC, for the bot's turn timeout plus one minute after each answer's last event (three minutes by default). Nothing about it is logged. See [Privacy](https://github.com/boldare/askdare/blob/main/docs/privacy.md#turn-log).

## 0.5.3

### Patch Changes

- fe4de07: The token budget reserved before each model call now counts a conversation's history once. Before, after a message in which the bot called tools, the next message reserved the input of all its model calls, about three times the history after one with three calls, so long conversations with tool-using bots ran out of `dailyTokensPerIp` a few turns early. Real usage still replaces the reservation when the message ends, and `onUsage` still reports the summed counts. Nothing to change.

## 0.5.2

### Patch Changes

- 1cbfce3: Token budgets now count input read from the prompt cache as a tenth of a token, close to what it costs. Before, `dailyTokens`, `dailyTokensPerIp` and `globalDailyTokens` charged it at full weight, so a long conversation ran out of the default per-IP budget after about 13 turns while costing cents. Everything else (other input, cache writes, output) still counts as whole tokens, and the estimate reserved before each model call is unchanged. `onUsage` still reports the raw token counts from OpenAI.
  
  Budgets now last longer for conversations with a warm cache; the money ceiling in the cost guide still holds when you take 10 × the cached-input price into account. Nothing to change unless you sized your budgets for full-weight cached input.
- 5dbcb19: Answers no longer show the same citation marker twice in a row: `[1] [1]` and `[1][1]` become `[1]`, while streaming and in reloaded history. A Responses-compatible server that leaves out the optional usage details (`input_tokens_details`, `output_tokens_details`) no longer fails the turn; the missing counts are reported as 0.

## 0.5.1

### Patch Changes

- 87d0133: The `jose` dependency, which encrypts the resume token, is updated to 6.2.18.
- da8f8dc: Answers render more Markdown correctly: the bundled `marked` is updated to 18.2.1, with fixes for block quotes and lists with lazy lines, tabs, link destinations, bracket escapes in code spans, task-list markers and trailing blank lines in fenced code. `@boldare/askdare/react` grows by about 0.5 KB gzipped; its size budget is now 34 KB (ADR-0028).
- 5b84434: The `openai` dependency is updated to 7.62.0 (from 7.56.0). Nothing changes in how askdare calls the API.

## 0.5.0

### Minor Changes

- 2be0e0a: Optional bot protection, both off by default; a bot that turns neither on works as in 0.4.
  
  - **Human check with Cloudflare Turnstile:** `security: { humanVerifier: turnstile({ siteKey }) }` in `defineBot`, with the secret key in `TURNSTILE_SECRET_KEY`. The chat shows the Turnstile widget when it needs a new session, and `/session` checks the token with Cloudflare; renewing a live session needs no new check for 24 hours after the visitor passed one. For that bot only, the iframe's Content Security Policy allows `https://challenges.cloudflare.com` in `script-src` and `frame-src`. A chat inside your page must allow the same origin in your page's policy, and a headless chat renders the new `HumanCheck` primitive. To check tokens another way, implement the `HumanVerifier` type.
  - **`limits.requireSharedStore`** in `createChatHandler`: with `true`, the route refuses to load unless `limits.store` is shared, instead of only warning in production.
  
  New texts `humanCheck.label` and `error.humanCheck`, a `human-check` part, and `state.humanCheck` in the React hooks.
- 1b5c112: New `Disclosure` primitive in `@boldare/askdare/react`: the AI notice (EU AI Act, art. 50) for your own markup and for your own page in the widget's iframe. It shows `disclosure.text` with the `widget.disclosure.privacyUrl` link, takes children to replace the text, and renders nothing with `disclosure: false`. The default look now uses it, with the same markup as before.
  
  In development, `Root` and `EmbedRoot` note once in the console when the chat rendered without a `Disclosure` while the bot keeps the notice on; `widget.disclosure: false` silences it. `askdare doctor` lists bots with `disclosure: false` as information, not a failure. Nothing changes for existing bots.
- 1f19a17: Guardrails, all opt-in and set in `defineBot` (ADR-0019). A bot that sets none of them behaves exactly as before.
  
  - `moderation: { model, check?, categories?, message? }` runs OpenAI moderation on visitors' messages (`check: 'input'`, the default), on answers (`'output'`) or both. You choose the moderation model, which categories block (default: any flagged one) and the text visitors see. Each checked message adds one call to OpenAI's moderation endpoint.
  - `onInput(text, context)` and `onOutput(text, context)` return `{ action: 'allow' }` (or `undefined`), `{ action: 'block', message? }` or `{ action: 'redact', text }`. A hook that throws lets the text through and logs one line naming the hook.
  - While answers are checked (`onOutput`, or moderation of output), they are held back on the server until complete, then sent whole, replaced or blocked; reasoning and tool status still stream. A blocked answer never reaches the browser, and a replaced one comes without its tool cards and reply options. For these bots the history shows an answer only once its check passed, and a conversation takes one turn at a time (a second message meanwhile gets `rate_limited`).
  - Blocked turns end with the existing `content_blocked` error, with your text or the translated default. Nothing blocked or redacted is logged as content. Attached files are not checked.
  - `toolResults: 'untrusted'` hands tool results to the model wrapped as third-party data that it must not follow as instructions. Recommended for tools that return text from outside your control.
  
  New exported types: `GuardrailOptions`, `ModerationConfig`, `GuardHook`, `GuardVerdict` and `GuardContext`. See `docs/guardrails.md`.
- 1b94b92: Built-in texts in Czech, German, Spanish, French and Italian, next to English and Polish. `widget.locale` set to one of these languages, or `'auto'` on a page or browser in one of them, now shows the chat and the launcher in that language with no `widget.texts` of your own. Your overrides still win. Other languages keep showing English.
- 5aecb96: Public API clean-up before 1.0 (ADR-0020, ADR-0021).
  
  - **`defineBot` now returns a `BotHandle`**, which exposes only `id` and `embedPath`. Pass it to `createChatHandler`, `getChatConfig` and `getEmbedConfig` as before. The resolved `Bot` type, with its filled-in defaults, is no longer exported. If you annotated a variable as `Bot`, use `BotHandle` (or `BotDefinition` for the input). Passing an object that didn't come from `defineBot` now throws a clear `TypeError`.
  - **`ERROR_CODES` and `ErrorCode` are exported** from `@boldare/askdare`, so you can switch on the `code` that `onError` and the chat report.
  - Node.js 26 joins the support matrix.
  - `zod` stays a required peer: `defineBot` validates every definition with it.
  
  Type-only removals can't warn at runtime a minor ahead, so this changeset names the replacements instead.

### Patch Changes

- 7f962ab: Screen readers now hear a finished answer once, as its rendered text. The conversation (`Messages`) is still a `log` but no longer a live region, since text growing inside a message was read in fragments or not at all; a visually hidden `status` next to it (`data-ask-part="announcement"`) announces each answer when it ends. Answers restored after a reload aren't read out. New guide, `docs/accessibility.md`: the dated WCAG 2.2 AA conformance statement, with its scope, method, manual review and known limitations.
- 8744972: New guide, `docs/compliance.md`: what the AI Act, the GDPR and the European Accessibility Act ask of a website chatbot, what askdare does about each, and the decisions left to you. It covers the AI disclosure, OpenAI's DPA, retention and deletion, `safety_identifier`, OpenAI's data residency (which doesn't cover the Conversations API askdare uses), the resume token in a chat inside your page, and hosts other than Vercel and Heroku (Docker, `next start`, OpenNext; no Edge runtime). It isn't legal advice.
- b5f3c44: A conversation that outgrows the model's context window now ends with "This conversation is too long. Please start a new one." (`invalid_input`, key `error.conversationTooLong`) instead of a generic "temporarily unavailable" error, should OpenAI ever refuse it. askdare keeps sending the deprecated `truncation: 'auto'` until OpenAI announces a shutdown date, so long conversations keep working as before.
- 6aacbb8: `askdare doctor` warns when OpenAI has announced a shutdown date for a bot's model or its transcription model, with the date from the OpenAI API and a link to OpenAI's deprecations page for the replacement.
- 5d745bf: A chat that fills the screen (on a phone, or a desktop page zoomed to 400%) keeps keyboard focus until it is closed, instead of letting it move to the page hidden behind it (WCAG 2.4.11).
- 08a1b01: A bot's `widget.css` can no longer reach the host page when the chat is inside a page. A stray `}` used to close the `@scope` block early, so a typo like `a { color: red } } body { display: none }` applied `body { display: none }` to the whole page. Stray closing braces are now dropped, and unclosed blocks or strings are closed, so every rule stays scoped to the chat.
- 0c0ccda: Server logs no longer risk carrying what a visitor wrote. When OpenAI rejects a request with a message that quotes the value it refused, or any other failure reaches the default error log (no `onError` set), quoted values longer than 32 characters are replaced, API keys are cut to their prefix and the message is capped at 300 characters. Status, error code, request ID and stack frames stay, so the logs remain useful for debugging.
- fe8f7d8: Docs: releases are now tested on an iPhone viewport in WebKit (Safari's engine) automatically, and no longer wait on manual checks in Safari on iOS or with screen readers. The accessibility statement says so: screen readers are not tested by hand, and what they rely on is checked by the automated tests.
- c8ed689: Docs for 0.5: `privacy.md` covers the moderation calls to OpenAI and Cloudflare as a processor for the human check, `troubleshooting.md` covers guardrail blocks, the one-turn-at-a-time hold and a failing human check, `cli.md` lists doctor's note about the AI notice, `styling.md` lists the `announcement` part, and the package READMEs list what is new in 0.5 and `limits.requireSharedStore`.
- a190bcd: Streamed answers stay smooth however long they get: `Markdown` now re-lexes and re-renders only the last blocks of a message on each delta, instead of the whole answer. Sanitizing is unchanged.
- 8fba8ee: Bots with `replies: 'suggest'` no longer write their answer twice. Current models mark an answer written before the `suggest_replies` call as commentary, and askdare took that as an unfinished turn and asked the model again, which repeated the answer. Text followed only by reply options now ends the turn as the answer, and the history shows it once.

## 0.4.0

### Minor Changes

- de9caf4: New route `GET <basePath>/config/<bot>?lang=<tag>`: the bot's public configuration in one language, built like the chat document's, so it never carries the model, instructions, tools or vector stores. It prepares switching the chat's language in place (ADR-0014, step 2). A bot with a fixed locale ignores `lang`, and an invalid tag answers `400` with `invalid_input`. Additive within protocol version 1.
- 82af455: A bot can show a page of your app in the widget's iframe instead of askdare's own (ADR-0018). Set `defineBot({ embedPath: '/askdare/support' })`, and the chat route redirects the iframe there with the visitor's language and the mode; the loader on the embedding sites doesn't change. `@boldare/askdare/next` adds `getEmbedConfig({ bots, bot, searchParams })`, the configuration for that page, and `embedPageHeaders({ bots, bot })`, the `frame-ancestors`, `Permissions-Policy` and `Referrer-Policy` headers it must send, to send from `proxy.ts`. `askdare doctor` follows the redirect and checks the page: no redirect in front of it, `EmbedRoot` on it, who may frame it and the microphone rule. The page renders the chat with `EmbedRoot` from `@boldare/askdare/embed`.
- 1e30933: Your own page in the widget's iframe (ADR-0018). A new entry, `@boldare/askdare/embed`, exports `EmbedRoot`: render it on the page a bot's `embedPath` points to, with `getEmbedConfig`, and put `DefaultChat`, an ejected copy or your own markup inside. It connects to the loader on the embedding site exactly as askdare's own page does (identity, `configure`, events, closing, language switches), so the widget on every site uses your components and draws your `toolRenderers`. Inside `EmbedRoot`, `DefaultChat` and an ejected copy of it own the document: an `h1` and a close button. A new hook, `useFrame()`, gives your own markup the same close action. The loader answers a new `askdare:hello` from its own iframe, so a page that hydrates after its load event still connects. Send the page's headers from `proxy.ts` with `embedPageHeaders`; the guide is in Embedding.
- e1fadd3: The chat switches its language in place (ADR-0014, step 2). When the page calls `askdare('configure', { locale })` or follows `<html lang>` with `data-follow-lang`, the chat no longer reloads: it fetches its texts for the new language from `GET <basePath>/config/<bot>` and keeps the conversation, the unsent message and an answer still streaming, which now finishes instead of being reported as `stopped`. New answers follow the new language. If the texts can't be loaded, the chat reloads as before. In React, a `Root` whose config changes only its `locale` switches the same chat instead of starting another one. `GET /config/<bot>` also answers `Content-Language`, the language its texts are written in.
- c994c50: A bot can give its texts per language: `widget.texts` also takes `{ en: {...}, pl: {...} }`, one set of overrides per language, so a chat with `locale: 'auto'` shows your own texts in each language (ADR-0014, step 2). A visitor gets the set for their language tag, else one for the same language; a language without a built-in dictionary gets the `en` set. The launcher on the page follows the same sets. A set's key wins over the `title`, `greeting`, `placeholder` and `launcherLabel` shortcuts for its language. The flat form is unchanged and still applies in every language. The chat document's `lang` follows a set written for the visitor's language.
- 3c7a2ca: Tool cards in the chat inside your page (ADR-0017). Give `Root` your components with `toolRenderers={{ find_slots: SlotList }}`, and the chat draws each tool's `ui` payload with its component under the answer, live and after a reload. A component gets `{ data, name, callId }`, typed from the tool with `ToolRendererProps<typeof findSlots>` and `import type`; `satisfies ToolRenderers<[typeof findSlots]>` checks the whole map. New primitives: `ToolResults` (parts `tool-results` and `tool-result`, with `data-ask-tool`), which `DefaultChat` places under the answer's text, and `Link`, which allows only `https`, `http` and `mailto` URLs from a payload. A tool without a component shows nothing, and a component that throws leaves out only its card. In the script-tag widget, a bot draws them when its iframe shows your own page (`embedPath` and `EmbedRoot`); askdare's own iframe page has no components to draw them with.
- 4ff33c4: Tools can pick what the visitor sees of their result (ADR-0017). `defineTool({ ui: (result) => data })` returns plain JSON of at most 8 KB for a card, list or table; only that reaches the browser, never the result itself. The server sends it as a new `tool.ui` event after the call (additive within protocol version 1), and `POST /history` brings every answer's payloads back as `ui` after a reload. At most 4 per answer, in call order; a failed call, a throwing `ui` or a payload over the limits shows nothing. `Tool` now carries the tool's name and payload type (`Tool<Name, Ui>`), so the React components that draw the payloads (`toolRenderers`) are typed from the tool. The browser keeps them on `ChatMessage.ui`.

### Patch Changes

- ca03828: Dependencies: `openai` ^7.56.0 (was ^7.52.0) and `jose` ^6.2.17 (was ^6.2.15). Nothing changes in askdare's API.
- 95fb6e2: The README's "What you get" picture now shows what 0.4 adds: tool cards, drawn by your own React components, your own page inside the widget, and texts per language.

## 0.3.0

### Minor Changes

- bca8d48: The chat can show clickable reply options under the latest answer ("Yes, book it", "Show prices"), in the widget and inside a page. A click sends the option as the visitor's own message. It adds a `replies` protocol event (additive in protocol version 1) with `replies` on the latest answer in the history, `ChatMessage.replies`, the `QuickReplies` primitive with the `replies` and `reply` parts, the theme variant `replies` (`answer` puts the options under the answer, `composer` puts them in one row above the message field), the `message.replies` text, and `source: 'reply'` on the `message.sent` chat event. Options are plain text: at most four, up to 80 characters each, without links. The model suggests options with `widget.replies: 'suggest'`, and a tool defines them with `defineTool({ replies })` (ADR-0015).
- 9fed4d3: A tool can offer clickable reply options derived from its result: `defineTool({ replies: (result) => ['Track the parcel', 'Talk to a person'] })`. `replies` gets the successful result as the model received it (parsed back from JSON) and is typed from `execute`; the options come back after a reload, from the stored call. The same limits as every reply option apply: at most four, up to 80 characters, plain text without links. Only the options reach the browser, never the tool's result (ADR-0015).
- 35ee326: The chat can switch language without a page load (ADR-0014, step 1). On a page with a bot set to `locale: 'auto'`, `askdare('configure', { locale: 'pl' })` or `data-follow-lang` on the script tag (which follows the page's `<html lang>`) switches the launcher's texts at once and reloads the chat in the new language. The visitor keeps their conversation; new answers follow the new language, as `context.locale` in your `instructions`. An answer still streaming during the switch is reported as `message.received` with `outcome: 'stopped'`, and the server still finishes and stores it. A bot with a fixed locale ignores the switch and says so once in the console. A `configure` call with only `locale` keeps the greeting, starters and context set before. In React, pass the new `locale` to `getChatConfig` as before.
- 7357c6f: Reply options suggested by the model (ADR-0015). With `widget.replies: 'suggest'`, a bot gets the built-in tool `suggest_replies`: the model can offer 2–4 short replies under an answer, which visitors click instead of typing. The server answers the call itself (no bot code runs), cleans the options up and sends them in the `replies` event; after a reload, the history brings back the options of the latest answer. When the model suggests them after its answer, the message ends without another model call; otherwise it takes one more. `suggest_replies` is now a reserved tool name. Off by default: it costs about 250 input tokens per model call, and sometimes a model call (docs/costs.md).

### Patch Changes

- 91e6826: The bundled docs no longer say that compaction comes in 0.3, or that `embedPath` and `toolRenderers` come in 0.3: compaction has no release yet, and the other two are planned for 0.4.
- d08bd22: The README's "What you get" picture now shows what 0.3 adds: clickable answers suggested by the model, reply options from your tools, switching the chat's language from the page, and the one-click deploy.
- 9cb8282: Reply options with characters the visitor can't see are dropped: zero-width and tag characters, direction marks, private-use and unassigned code points. A click sends an option as the visitor's own message, so it now always says exactly what they read. Emoji built with the zero-width joiner still work.

## 0.3.0-rc.1

### Patch Changes

- d08bd22: The README's "What you get" picture now shows what 0.3 adds: clickable answers suggested by the model, reply options from your tools, switching the chat's language from the page, and the one-click deploy.

## 0.3.0-rc.0

### Minor Changes

- bca8d48: The chat can show clickable reply options under the latest answer ("Yes, book it", "Show prices"), in the widget and inside a page. A click sends the option as the visitor's own message. This release adds the groundwork: a `replies` protocol event (additive in protocol version 1) with `replies` on the latest answer in the history, `ChatMessage.replies`, the `QuickReplies` primitive with the `replies` and `reply` parts, the theme variant `replies` (`answer` puts the options under the answer, `composer` puts them in one row above the message field), the `message.replies` text, and `source: 'reply'` on the `message.sent` chat event. Options are plain text: at most four, up to 80 characters each, without links. Model-suggested and tool-defined options, which fill them, come in later releases (ADR-0015).
- 9fed4d3: A tool can offer clickable reply options derived from its result: `defineTool({ replies: (result) => ['Track the parcel', 'Talk to a person'] })`. `replies` gets the successful result as the model received it (parsed back from JSON) and is typed from `execute`; the options come back after a reload, from the stored call. The same limits as every reply option apply: at most four, up to 80 characters, plain text without links. Only the options reach the browser, never the tool's result (ADR-0015).
- 35ee326: The chat can switch language without a page load (ADR-0014, step 1). On a page with a bot set to `locale: 'auto'`, `askdare('configure', { locale: 'pl' })` or `data-follow-lang` on the script tag (which follows the page's `<html lang>`) switches the launcher's texts at once and reloads the chat in the new language. The visitor keeps their conversation; new answers follow the new language, as `context.locale` in your `instructions`. An answer still streaming during the switch is reported as `message.received` with `outcome: 'stopped'`, and the server still finishes and stores it. A bot with a fixed locale ignores the switch and says so once in the console. A `configure` call with only `locale` keeps the greeting, starters and context set before. In React, pass the new `locale` to `getChatConfig` as before.
- 7357c6f: Reply options suggested by the model (ADR-0015). With `widget.replies: 'suggest'`, a bot gets the built-in tool `suggest_replies`: the model can offer 2–4 short replies under an answer, which visitors click instead of typing. The server answers the call itself (no bot code runs), cleans the options up and sends them in the `replies` event; after a reload, the history brings back the options of the latest answer. When the model suggests them after its answer, the message ends without another model call; otherwise it takes one more. `suggest_replies` is now a reserved tool name. Off by default: it costs about 250 input tokens per model call, and sometimes a model call (docs/costs.md).

### Patch Changes

- 9cb8282: Reply options with characters the visitor can't see are dropped: zero-width and tag characters, direction marks, private-use and unassigned code points. A click sends an option as the visitor's own message, so it now always says exactly what they read. Emoji built with the zero-width joiner still work.

## 0.2.0

### Minor Changes

- 1a1659f: New command `npx @boldare/askdare add ui`: copies the source of the chat's default look (React components and their stylesheet) into `components/askdare`, or the folder given with `--dir`, so you can change it freely. It never overwrites files. The copy imports only `@boldare/askdare/react`, and you switch to it by changing one import of `DefaultChat`.
- ac878e6: The page can now hear what happens in the chat, for analytics such as GA4 or a GTM `dataLayer`: `askdare('on', type, listener)` with the script tag, or `onEvent` on `Root` in React. Events cover the chat opening and closing, messages sent, answers received, ratings, errors and starting over. They carry metadata only, such as counts, durations and outcomes, and never message text. See the "Chat events" guide (ADR-0013).
- 9bd1b16: Visitors' ratings of answers reach `createChatHandler({ onFeedback })`: 👍, 👎 with an optional comment, or the rating taken back, with the conversation and answer IDs for your own review. Each answer carries an encrypted rating handle in `message.end` and in the history, bound to the visitor or signed-in user, and `POST /feedback` accepts a rating only from them. A bot turns ratings off with `widget.feedback: false`. askdare stores no ratings.
- 05076dc: The chat shows 👍 and 👎 under each answer when `createChatHandler` has `onFeedback`. After a 👎 it asks "What went wrong?" with an optional comment, a second click takes a rating back, and the browser remembers the visitor's ratings across reloads. New text keys `feedback.*` (English and Polish) and parts `feedback`, `feedback-button`, `feedback-comment` and its children. In your own React markup, use `FeedbackButton` and `actions.rate`. See the new Answer ratings guide.
- d789913: The config that `npx @boldare/askdare init` writes now reads three optional environment variables. `ASKDARE_INSTRUCTIONS` and `ASKDARE_GREETING` replace the bot's default instructions and greeting, and `ASKDARE_ALLOWED_ORIGINS` lists the other sites that may embed the chat, comma-separated. Blank values fall back to the defaults, and trailing slashes are dropped from origins. Without the variables the bot behaves as before. The starter's Vercel button asks for the instructions and greeting, and its Heroku `app.json` offers all three.
- 48ddabf: New entry `@boldare/askdare/react`: the chat inside a page of your own Next.js app, without an iframe. `Root` runs one bot's chat, `DefaultChat` is the widget's look ready to place, and the hooks (`useChat`, `useChatState`, `useMessage`) and primitives (`Messages`, `MessageList`, `Message`, `MessageText`, `Composer`, `Input`, `Send` and the rest) let you write your own markup on the same parts and tokens. `getChatConfig({ bots, bot })` from `@boldare/askdare/next` gives a Server Component the public configuration to pass to `Root`. React 19 is a new optional peer dependency; the script-tag widget needs nothing new. The chat talks only to its own origin, and a page that renders it shares its scripts' access to the conversation: on sites that run scripts they don't trust, keep the iframe widget.
- 94a1e30: `createChatHandler({ onUsage })` reports every chat turn once its answer has streamed, failed turns included: the tokens it used (input, cached and cache-write input, output and reasoning), the model that answered, how long it took and which tools it called, with pseudonyms instead of IDs and never any message text. Use it for cost tracking and tracing. `onError` may now be async too, and a hook that throws no longer reaches the request: askdare logs its error's name instead.

### Patch Changes

- 7c9fb36: Source links under an answer are checked like links inside it: only `http`, `https` and `mailto` URLs become links, and anything else shows as plain text. Before, they relied on the protocol validator alone.
- 66da550: The README links to askdare.vercel.app/deploy, where the one-click deploy of the starter takes about five minutes.
- c0c1a7f: docs: the one-click deploy takes about five minutes, and askdare.vercel.app/deploy makes the `CHAT_SECRET` for the Vercel form.
- 45ef7de: Fixes in the chat inside a page and its default look:
  
  - An answer or a transcript returns focus to the message field only when focus was in the chat or nowhere, never from the page's own fields, and without scrolling the page. `actions.focus()` still always moves it.
  - Ratings of one answer go out one at a time: quick 👍 then 👎 ends with what the server took, and a failed one goes back to the last rating it confirmed.
  - A comment after 👎 stays in its form until it is sent, so a failed send no longer loses the text.
  - No new dictation starts while the last one is being transcribed.
  - `<Root>` unmounting stops the answer being streamed and the uploads still running.
  - `Composer`: an `onSubmit` that calls `preventDefault()` takes the message over, Enter in the `Input` goes through `onSubmit` too, and an `onPaste` that prevents the default keeps the files out.
  - Escape outside the chat is left to the page also with `headingLevel={1}`, and Escape that a handler already used is ignored. The question before a new conversation is modal only in the iframe.
  - The default look's stylesheet styles only the chat inside `DefaultChat`, never a headless chat in the same document.
  - The rating buttons and the question after 👎 scroll into view at the end of the conversation, and messages no longer re-render on every change of the chat.
- 9540d46: The README's "What you get" picture now shows what 0.2 adds: the chat inside your own page with React, ratings of answers, observability with OpenTelemetry, and chat events for analytics.
- 1c45e8a: With reduced motion, the launcher icon no longer turns as it swaps between chat and close.
- 8608d69: Starting a new conversation now shows that it is working: the question stays open while the old conversation is deleted, with its icon turning and its buttons waiting. Before, nothing visible happened until the server answered.
- 8d81c46: The floating chat opens with a livelier animation and now animates out when it closes; the launcher icon turns between chat and close, and phones slide the full-screen chat up. Reduced motion still turns all of it off.
- eb7b7aa: The chat window is built with Preact 11.2. It looks and works the same.

## 0.2.0-rc.3

### Patch Changes

- 66da550: The README links to askdare.vercel.app/deploy, where the one-click deploy of the starter takes about five minutes.
- c0c1a7f: docs: the one-click deploy takes about five minutes, and askdare.vercel.app/deploy makes the `CHAT_SECRET` for the Vercel form.
- 1c45e8a: With reduced motion, the launcher icon no longer turns as it swaps between chat and close.

## 0.2.0-rc.2

### Minor Changes

- ac878e6: The page can now hear what happens in the chat, for analytics such as GA4 or a GTM `dataLayer`: `askdare('on', type, listener)` with the script tag, or `onEvent` on `Root` in React. Events cover the chat opening and closing, messages sent, answers received, ratings, errors and starting over. They carry metadata only, such as counts, durations and outcomes, and never message text. See the "Chat events" guide (ADR-0013).
- d789913: The config that `npx @boldare/askdare init` writes now reads three optional environment variables. `ASKDARE_INSTRUCTIONS` and `ASKDARE_GREETING` replace the bot's default instructions and greeting, and `ASKDARE_ALLOWED_ORIGINS` lists the other sites that may embed the chat, comma-separated. Blank values fall back to the defaults, and trailing slashes are dropped from origins. Without the variables the bot behaves as before. The starter's Vercel button asks for the instructions and greeting, and its Heroku `app.json` offers all three.

### Patch Changes

- 9540d46: The README's "What you get" picture now shows what 0.2 adds: the chat inside your own page with React, ratings of answers, observability with OpenTelemetry, and chat events for analytics.
- 8608d69: Starting a new conversation now shows that it is working: the question stays open while the old conversation is deleted, with its icon turning and its buttons waiting. Before, nothing visible happened until the server answered.
- 8d81c46: The floating chat opens with a livelier animation and now animates out when it closes; the launcher icon turns between chat and close, and phones slide the full-screen chat up. Reduced motion still turns all of it off.

## 0.2.0-rc.1

### Patch Changes

- eb7b7aa: The chat window is built with Preact 11.2. It looks and works the same.

## 0.2.0-rc.0

### Minor Changes

- 1a1659f: New command `npx @boldare/askdare add ui`: copies the source of the chat's default look (React components and their stylesheet) into `components/askdare`, or the folder given with `--dir`, so you can change it freely. It never overwrites files. The copy imports only `@boldare/askdare/react`, and you switch to it by changing one import of `DefaultChat`.
- 9bd1b16: Visitors' ratings of answers reach `createChatHandler({ onFeedback })`: 👍, 👎 with an optional comment, or the rating taken back, with the conversation and answer IDs for your own review. Each answer carries an encrypted rating handle in `message.end` and in the history, bound to the visitor or signed-in user, and `POST /feedback` accepts a rating only from them. A bot turns ratings off with `widget.feedback: false`. askdare stores no ratings.
- 05076dc: The chat shows 👍 and 👎 under each answer when `createChatHandler` has `onFeedback`. After a 👎 it asks "What went wrong?" with an optional comment, a second click takes a rating back, and the browser remembers the visitor's ratings across reloads. New text keys `feedback.*` (English and Polish) and parts `feedback`, `feedback-button`, `feedback-comment` and its children. In your own React markup, use `FeedbackButton` and `actions.rate`. See the new Answer ratings guide.
- 48ddabf: New entry `@boldare/askdare/react`: the chat inside a page of your own Next.js app, without an iframe. `Root` runs one bot's chat, `DefaultChat` is the widget's look ready to place, and the hooks (`useChat`, `useChatState`, `useMessage`) and primitives (`Messages`, `MessageList`, `Message`, `MessageText`, `Composer`, `Input`, `Send` and the rest) let you write your own markup on the same parts and tokens. `getChatConfig({ bots, bot })` from `@boldare/askdare/next` gives a Server Component the public configuration to pass to `Root`. React 19 is a new optional peer dependency; the script-tag widget needs nothing new. The chat talks only to its own origin, and a page that renders it shares its scripts' access to the conversation: on sites that run scripts they don't trust, keep the iframe widget.
- 94a1e30: `createChatHandler({ onUsage })` reports every chat turn once its answer has streamed, failed turns included: the tokens it used (input, cached and cache-write input, output and reasoning), the model that answered, how long it took and which tools it called, with pseudonyms instead of IDs and never any message text. Use it for cost tracking and tracing. `onError` may now be async too, and a hook that throws no longer reaches the request: askdare logs its error's name instead.

### Patch Changes

- 7c9fb36: Source links under an answer are checked like links inside it: only `http`, `https` and `mailto` URLs become links, and anything else shows as plain text. Before, they relied on the protocol validator alone.
- 45ef7de: Fixes in the chat inside a page and its default look:
  
  - An answer or a transcript returns focus to the message field only when focus was in the chat or nowhere, never from the page's own fields, and without scrolling the page. `actions.focus()` still always moves it.
  - Ratings of one answer go out one at a time: quick 👍 then 👎 ends with what the server took, and a failed one goes back to the last rating it confirmed.
  - A comment after 👎 stays in its form until it is sent, so a failed send no longer loses the text.
  - No new dictation starts while the last one is being transcribed.
  - `<Root>` unmounting stops the answer being streamed and the uploads still running.
  - `Composer`: an `onSubmit` that calls `preventDefault()` takes the message over, Enter in the `Input` goes through `onSubmit` too, and an `onPaste` that prevents the default keeps the files out.
  - Escape outside the chat is left to the page also with `headingLevel={1}`, and Escape that a handler already used is ignored. The question before a new conversation is modal only in the iframe.
  - The default look's stylesheet styles only the chat inside `DefaultChat`, never a headless chat in the same document.
  - The rating buttons and the question after 👎 scroll into view at the end of the conversation, and messages no longer re-render on every change of the chat.

## 0.1.0

### Minor Changes

- da333a2: First release of askdare: an AI chat for any website, served by your Next.js app and built on the official OpenAI SDK (Responses and Conversations APIs). It succeeds `@boldare/openai-assistant`, which stopped working when OpenAI shut down the Assistants API.
  
  - **Integration:** a bot in `askdare.config.ts` (`defineBot`), one catch-all route (`createChatHandler`) and one script tag on any website (`widget.js?bot=<id>`). `npx @boldare/askdare init` sets it up, and `npx @boldare/askdare doctor` checks the key, models, vector store, headers and allowed sites, locally or deployed.
  - **Embedding:** a small loader and an isolated iframe served by your app, shown only on the sites in `security.allowedOrigins`. As a bubble, behind your own button (`data-launcher="none"`) or inside the page (`data-mode="inline"`), driven by `askdare('open' | 'close' | 'toggle' | 'configure' | 'identify')`.
  - **No database:** conversations live in OpenAI's Conversations API, and the browser keeps an encrypted resume token. Visitors can start a new conversation, which deletes the old one and its files.
  - **Knowledge base:** `npx @boldare/askdare kb sync <folder>` mirrors your documents to a vector store, and answers cite your pages.
  - **Tools:** `defineTool` with Zod schemas, validated arguments, timeouts and output limits. Tools see only verified context.
  - **Attachments and voice:** images and PDFs (checked by their bytes, re-encoded in the browser, referenced by encrypted handles), and dictation into the message field.
  - **Signed-in visitors:** `askdare('identify', token)` with a JWT your backend signs.
  - **Safety and cost:** short-lived encrypted sessions; rate limits; daily token and speech budgets per visitor, IP, bot and app, reserved per model call; a kill switch; sanitized Markdown; no cookies; no message content in logs; `onError` for your monitoring. In development, the chat and the log say what is wrong with the setup.
  - **Look:** four themes (Aura, Halo, Sage, Care) in light and dark, your own with `defineTheme`, `--ask-*` tokens and `data-ask-part` parts for your CSS, English and Polish texts with overrides for every key, and an AI disclosure. Keyboard, focus and screen reader support, checked with axe.
  - **Docs in the package:** the guides (`docs/`), `llms.txt` and a skill for AI coding agents (`skills/askdare`), always matching the installed version.
  
  For limits shared across several server instances, add `@boldare/askdare-upstash`.

### Patch Changes

- 3bf0dd0: Requires `openai` 7.52.0 and `jose` 6.2.15 or newer. Nothing changes in how askdare calls the API or signs tokens.
- ef92f7a: Closing the chat from inside it returns keyboard focus to the page in Firefox too, not only in Chromium. `doctor` and `init` no longer report `.env.local` as not ignored in a project without git when its `.gitignore` has folder negations such as `!.yarn/patches`, as create-next-app's does.
- 13259d4: When the chat opens with a stored conversation and the server refuses the session, it shows the server's reason (explained in development) instead of "Could not load the previous conversation." The conversation stays stored for the next try.
- 4b7512b: The launcher's label is a part, `launcher-label`, so a site can hide it on small screens and show only the orb or picture (see Styling). A chat placed in the page (`data-mode="inline"`) no longer sits above the page's own fixed elements, such as a sticky header or a bottom bar.
- 342a931: Requires the `openai` SDK 7.51.0 or newer (was 7.45.1). Nothing changes in how askdare calls the API.
- 9d4a548: The README is shorter, with three steps to a working chat and a map of the guides. Getting started explains how AI coding agents use the docs and the skill in the package.
- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.
- 4b9cfed: The chat window is built with Preact 11. It looks and works the same.

## 0.1.0-rc.4

### Patch Changes

- 3bf0dd0: Requires `openai` 7.52.0 and `jose` 6.2.15 or newer. Nothing changes in how askdare calls the API or signs tokens.
- 9d4a548: The README is shorter, with three steps to a working chat and a map of the guides. Getting started explains how AI coding agents use the docs and the skill in the package.
- 4b9cfed: The chat window is built with Preact 11. It looks and works the same.

## 0.1.0-rc.3

### Patch Changes

- 4b7512b: The launcher's label is a part, `launcher-label`, so a site can hide it on small screens and show only the orb or picture (see Styling). A chat placed in the page (`data-mode="inline"`) no longer sits above the page's own fixed elements, such as a sticky header or a bottom bar.
- 342a931: Requires the `openai` SDK 7.51.0 or newer (was 7.45.1). Nothing changes in how askdare calls the API.

## 0.1.0-rc.2

### Patch Changes

- f25bb19: Docs: a database from the Vercel Marketplace (Upstash for Redis) sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`, and one from the Upstash console has the `UPSTASH_REDIS_REST_*` names. The store reads both, as before.
- 68d94e6: The npm pages link to the website, https://askdare.vercel.app, with the docs and a live demo of every theme.

## 0.1.0-rc.1

### Patch Changes

- 13259d4: When the chat opens with a stored conversation and the server refuses the session, it shows the server's reason (explained in development) instead of "Could not load the previous conversation." The conversation stays stored for the next try.

## 0.1.0-rc.0

### Minor Changes

- da333a2: First release of askdare: an AI chat for any website, served by your Next.js app and built on the official OpenAI SDK (Responses and Conversations APIs). It succeeds `@boldare/openai-assistant`, which stopped working when OpenAI shut down the Assistants API.
  
  - **Integration:** a bot in `askdare.config.ts` (`defineBot`), one catch-all route (`createChatHandler`) and one script tag on any website (`widget.js?bot=<id>`). `npx @boldare/askdare init` sets it up, and `npx @boldare/askdare doctor` checks the key, models, vector store, headers and allowed sites, locally or deployed.
  - **Embedding:** a small loader and an isolated iframe served by your app, shown only on the sites in `security.allowedOrigins`. As a bubble, behind your own button (`data-launcher="none"`) or inside the page (`data-mode="inline"`), driven by `askdare('open' | 'close' | 'toggle' | 'configure' | 'identify')`.
  - **No database:** conversations live in OpenAI's Conversations API, and the browser keeps an encrypted resume token. Visitors can start a new conversation, which deletes the old one and its files.
  - **Knowledge base:** `npx @boldare/askdare kb sync <folder>` mirrors your documents to a vector store, and answers cite your pages.
  - **Tools:** `defineTool` with Zod schemas, validated arguments, timeouts and output limits. Tools see only verified context.
  - **Attachments and voice:** images and PDFs (checked by their bytes, re-encoded in the browser, referenced by encrypted handles), and dictation into the message field.
  - **Signed-in visitors:** `askdare('identify', token)` with a JWT your backend signs.
  - **Safety and cost:** short-lived encrypted sessions; rate limits; daily token and speech budgets per visitor, IP, bot and app, reserved per model call; a kill switch; sanitized Markdown; no cookies; no message content in logs; `onError` for your monitoring. In development, the chat and the log say what is wrong with the setup.
  - **Look:** four themes (Aura, Halo, Sage, Care) in light and dark, your own with `defineTheme`, `--ask-*` tokens and `data-ask-part` parts for your CSS, English and Polish texts with overrides for every key, and an AI disclosure. Keyboard, focus and screen reader support, checked with axe.
  - **Docs in the package:** the guides (`docs/`), `llms.txt` and a skill for AI coding agents (`skills/askdare`), always matching the installed version.
  
  For limits shared across several server instances, add `@boldare/askdare-upstash`.
