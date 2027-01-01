# ADR-0054: A Slack thread for every conversation, and taking a chat over by writing in it

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see "Settled with the maintainer"). Not built. Task m0, a live check in Slack, comes first and may change constants and defaults.
- **Date:** 2026-12-25
- **Amends:** [ADR-0044](0044-live-chat.md) (decision 1: a chat can also begin without a request; decision 4: the page also reads `POST /live` before one; decision 5: the port; decision 8: a second kind of thread).
- **Related:** [ADR-0004](0004-threat-model.md), [ADR-0022](0022-guardrails-implementation.md) (input and output checks), [ADR-0030](0030-handoff.md) (content levels), [ADR-0049](0049-size-budgets.md), [ADR-0050](0050-consent-settings.md) (consent). Tasks l1 (Slack availability) and l2 (the whole conversation) of 0.10.
- **Evidence:** the code of `release/0.10` at `f4dbdb9a`; a throwaway change to the chat, measured and then dropped; Slack's docs, read on 2026-12-25 (links where used).

**This is not legal advice.** It describes a setting. Whether a site may use it, and what it must tell visitors, is for the operator and their advisers.

## Context

Live chat (ADR-0044) opens a Slack thread when the visitor or the bot asks for a person. After the first Slack test, the maintainer suggested an optional second way: every conversation has a thread from its start, the team follows it there, and a person takes over by writing in it.

That changes three things ADR-0044 relied on:
- **Only a request sent anything to Slack.** Now every visitor's words would go there.
- **The bot was already silent when a person wrote.** Now a person can write while an answer streams.
- **The page knew when to look for replies.** Now nothing in the chat says that someone may join.

What stays: no database, queue or scheduler of askdare's own; nothing runs between requests; the client chooses nothing; no content or personal data in logs.

### What can be reused

| Piece | Today | With this setting |
| --- | --- | --- |
| Sealed reference in the message's metadata | Finds the conversation for a reply | The same, with a flag that says "this thread follows a conversation" |
| Live notes (`[askdare:live] live … <target>`) | Give the state and the thread | Unchanged. A person joining writes the same `live` note as today |
| The inbound route, signature, one-time event claims | Bring replies and ✅ | Unchanged |
| `POST /live`, `409 live_chat` | Replies, and the visitor's messages to the person | Unchanged. The page starts reading earlier |
| The turn's transcript (`onTranscript`'s report) | The visitor's text after `onInput`, the answer after output checks | What a post holds |
| `waitUntil` | Hooks after the response | Posts go out there |

So once a person has joined, **nothing is new**: the bot is silent, messages go both ways, and ✅ or `idleMinutes` ends the chat. The new parts are the posts before that, the joining itself and the page noticing it.

## Decision

### The setting: options, with one default each

askdare gives the site's developers choices and doesn't decide for them (the maintainer, 2026-12-25). Where teams reasonably differ, this ADR settles the default and names the other answers as options.

```ts
handoff: {
  content: 'transcript',      // the existing content level, required (decision 2)
  live: { mirror: true },     // or an object with any of the options below
}
```

`mirror: true` is enough to start. The content level isn't one of its options: it is the site's existing, separate choice of what may leave askdare, and the startup error names it.

| Option | Default | Other values | What it decides |
| --- | --- | --- | --- |
| `messages` | `'all'` | `'first'` | Every message, or only the opening until a person joins (2) |
| `from` | `1` | 2 to 10 | The visitor's message that opens the thread (6) |
| `when` | every conversation | a function of bot, language and identity | Which conversations get a thread (6) |
| `identity` | `false` | `true` | Whether the thread names a signed-in visitor (1) |
| `notice` | `true` | `false`; the words are a text | Whether askdare tells the visitor (1) |
| `limits` | `{ perMinute: 40, perVisitorPerDay: 5, perBotPerDay: 200 }` | up to 50, 100 and 10,000 | Posts a minute, and new threads a day (3, 6) |
| `whenBusy` | `'gaps'` | `'fewer'` | Near Slack's limit: posts are skipped, or fewer threads open (3) |
| `checkSeconds` | `15` | 5 to 60, or `false` | How often an open page looks for a person who joined (5) |
| `onDelete` | `'delete'` | `'keep'` | What happens in Slack when a conversation is deleted (7) |
| `takeOver`, in `slackLiveChannel` | `'reply'` | `'reaction'` | Whether any reply joins the chat, or a ✋ does first (4) |
| `people`, in `slackLiveChannel` | everyone in the channel | 1 to 50 Slack user IDs, or a function of the bot | Who may take over (4) |
| `idleMinutes`, existing, beside `mirror` | `30` | 1 to 240 | When the bot comes back by itself; ✅ brings it back at once (4) |

**Fixed for security or privacy:**

| What | Why |
| --- | --- |
| Off by default | It sends every visitor's words to a second system |
| Never more than `content` allows | One setting says what may leave askdare, and no other may widen it |
| The bot's input and output checks run first | Otherwise Slack gets what they block or redact |
| Every text is escaped and quoted | A visitor could mention people or fake the bot's words (T48, T50) |
| Every limit has an upper bound | A script could flood the channel or use up Slack's limit for live chats |
| Nothing goes out before a consent the bot requires | The consent would be worthless |
| Only visitors' conversations, never the playground's or `askdare eval`'s | Nobody there is told, and nobody can be helped |

**Fixed because there is no second way that works:** an answer that is streaming finishes first (decision 4), and nothing is queued for later (decision 3).

### 1. Privacy: the visitor is told before they write

- **`notice: true` adds a sentence to the notice under the message field,** from the first paint: "People from our team can read this chat and join it." It is a text like any other (`handoff.mirrored`, seven languages), so the site can reword it. Under the GDPR, a person is told who receives their data when it is collected ([Art. 13(1)(e)](http://publications.europa.eu/resource/celex/32016R0679)), so a line after the fact is too late.
- **It costs no bytes in the bundles.** The server appends it to `disclosure.text` in the bot's public configuration.
- **`notice: false`** is for a site that says it in its own words. `doctor` then warns, as it does when `widget.disclosure` is `false`, which leaves no place for the sentence. A chat that passes its own children to `Disclosure` must say it itself; the docs say so.
- **It doesn't wait for 0.11.** The setting works without consent, for a site with another legal basis. With ADR-0050's `consent`:
  - `'first-message'` needs no extra code: `/messages` refuses the message before a turn, and only a finished turn is posted.
  - `'first-form'` doesn't cover the chat, so it doesn't hold back the thread. The docs say so.
  - The built-in consent text must name the team as a reader for a bot with `mirror`, and that text needs its own version, so visitors who agreed to the old one are asked again. Whichever of the two features lands second does this.
- **Signed-in visitors:** with `identity: false` the thread says "signed in" and the visitor's pseudonym. With `true`, the opening post has the user's ID, name and e-mail, as a request has today. A support team often needs them; a team that only watches doesn't. A request for a person carries them either way.

**Why not** tell the visitor only when a person joins: by then the team has read everything. **Why not** require consent always: that is the site's decision, and consent is often the wrong legal basis (ADR-0050).

### 2. What the thread holds: whole turns, one post each

- **`content: 'transcript'` is required.** With `'none'` or `'summary'` the bot is refused at startup, naming both options, as in l2. The setting never widens the content level.
- **One post per turn, after the answer has ended:** the visitor's message and the answer together, each quoted under its label. It holds what the visitor saw: after `onInput`, moderation and output checks. A message the checks blocked is never posted.
- **A turn that failed** posts the visitor's message and "The bot could not answer." That is when a person is most useful.
- **The opening post** is today's request message with another first line ("A visitor is chatting with the bot. Write in this thread to take over."). It uses the same reader, so a conversation that began before the setting, or with `from: 3`, shows what came before, within 4,000 characters.
- **Each post carries the message's number** in the conversation, from the counter `maxTurns` already keeps. A post that was skipped shows as a gap: 4, then 6. No state is kept for it.
- **A post keeps within 4,000 characters.** A longer answer is cut, with a mark.
- **`messages: 'first'`** sends the opening post only. When a person joins, the rest follows in the thread through l2's method. It suits a busy site, or one that wants less data in Slack.
- **Never posted,** as today: developer notes, tool calls, form values and files (only "1 file").

| Option | Slack calls for a conversation of 10 turns | Personal data in Slack when nobody joins |
| --- | --- | --- |
| Visitor and bot posted apart | 20 | Everything |
| **`'all'`: one post per turn (the default)** | 10 | Everything |
| `'first'` | 1 | The opening |
| A summary by the model | 1 or more, plus a model call each time | A summary, which can name a person too |

**Why not a summary until a person joins:** it needs a model call per update, is late, and isn't clearly less personal. `'first'` gives the smaller footprint without a model. **Why not Slack's streaming methods:** [`chat.startStream`](https://docs.slack.dev/reference/methods/chat.startStream) allows about 20 calls a minute and requires a recipient user when streaming to a channel.

### 3. Slack's limits: gaps in the threads, or fewer threads

What Slack documents ([rate limits](https://docs.slack.dev/apis/web-api/rate-limits), [`chat.postMessage`](https://docs.slack.dev/reference/methods/chat.postMessage)):
- about one message a second per channel, with short bursts allowed;
- "several hundred messages per minute" for the whole workspace, with no exact number;
- a `429` with `Retry-After` stops that method for the app in that workspace. So **mirrored posts can block a live chat's messages,** in other channels too.
- Whether replies in a thread count toward the channel's limit is not documented. This ADR assumes they do.

Therefore:
- **`limits.perMinute`, 40 per bot,** counted in the rate-limit store before each post. It leaves room for live chats in the same channel. One post per turn makes that 40 turns a minute.
- **Near the limit, `whenBusy` decides.** The conversation itself is complete in askdare either way.
  - `'gaps'`: every conversation gets a thread. Above the limit a post is skipped, and the next post's number shows the gap. If the opening post was skipped, the next turn tries again.
  - `'fewer'`: new threads open only while less than half of `perMinute` is used, so the threads that exist rarely miss a post. A conversation without a thread tries again at its next turn.
- **Live chat goes first.** A mirrored post is never retried after a `429`. The instance then sends no mirrored posts until `Retry-After` has passed. Requests, live messages and closing lines keep their one retry.
- **`onError` hears once a day per bot** that posts were skipped, with the count's name and no content.
- **Each mirrored bot should have its own channel,** which `channel` already allows. Bots that share a channel share its limit.
- **Inbound load:** Slack may send the app an event for each of its own posts. The docs don't say. `receive` already drops them after the signature check. They would count toward Slack's [30,000 events an hour](https://docs.slack.dev/apis/events-api/) and the route's 600 requests a minute per IP.

**Why not "send it later":** without a queue or a scheduler, nothing runs between requests to send it. A site that reaches the limit often also has `'first'`, `from`, `when` and more channels.

### 4. Taking over: after the answer, by anyone in the channel

- **An answer that is streaming finishes first.** The person's message then lands right after it, and the bot is silent from there.
  - Today a person's note that lands during a turn makes that turn fail as busy (`notesSince` in `turn/item-turn.ts` accepts only handoff and form notes). With requests this is rare; here it would be common.
  - So the inbound side takes the conversation's hold, as every turn of a live bot does, and retries while a turn has it. The existing retry stops after 20 seconds for a thread that isn't new, so here it runs up to `turnTimeoutMs` plus a minute, within the route's `maxDuration`.
  - A message the visitor sends meanwhile gets `409 live_chat` and goes to the person through `POST /live`, as today.
- **The person may wait** as long as the answer takes, usually seconds. They aren't told.
- **Who:** everyone in the channel, by default. Slack's channel membership is the control teams already use. With `people`, a reply from anyone else doesn't reach the visitor, and the thread says so once.
- **`takeOver: 'reply'` or `'reaction'`.** With `'reply'`, every reply in the thread goes to the visitor, a colleague's side remark too. The opening post says so. With `'reaction'`, replies stay internal until someone reacts with ✋ (`raised_hand`) to a message in the thread. It uses the `reaction_added` event the app already gets, and no new scope.
- **The bot comes back** as today: a ✅ at once, or `idleMinutes` without a message, which the site sets. After that the thread goes on following the conversation, and a new reply takes over again. The closing line says that.
- **A request for a person** in a mirrored conversation goes to the same thread, also shown in the channel (`reply_broadcast`), so it stands out. One conversation has one thread.
- **After 30 days** the sealed reference expires. The next turn then opens a new thread.

**Why not cut the answer off:** the turn may run on another instance, and there is no pub/sub to reach it; the model's cost is spent anyway; and the visitor loses the text they are reading. **Why not a slash command:** Slack doesn't run them in threads (ADR-0044).

### 5. What the visitor sees, and how the page learns it

- **The same as after a request:** the line "Anna joined the chat.", the reply, and the footer that says a person writes. All exist, in every language. If the widget is closed, the badge counts the reply.
- **The page reads `POST /live` every `checkSeconds`,** 15 by default, while the bot has `mirror`, the page is visible, a conversation exists and no answer is streaming. It stops 10 minutes after the last message, and reads once when the page shows again. Once a person has joined, today's 3 seconds apply.
- **`checkSeconds: false`** turns these reads off. The page then learns that a person joined with the visitor's next message or a reload. It suits a site that wants no extra requests. The ten minutes are a constant, as today's intervals are; it can become an option when someone needs it.
- **The configuration gives the page** the number of seconds. Nothing else of the setting reaches the client.

| Way to learn it | Added to the React entry / headless / embed | Requests while nobody joins | Delay |
| --- | --- | --- | --- |
| `false`: only with the visitor's next message | 0 B more | 0 | Until they write or reload |
| **`15`, for 10 minutes (the default)** | **+74 / +97 / +94 B** | 4 a minute, about 40 after the last message | Up to 15 s |
| `5`, the fastest | the same | 12 a minute, about 120 after the last message | Up to 5 s |
| A held stream | not measured; more code (ADR-0044) | 1 open function per visitor | About 1 s |

- **Measured** on 2026-12-25 with `scripts/react-size.mjs`, gzipped, on a laptop: 38,443 → 38,517 B, 13,850 → 13,947 B and 14,835 → 14,929 B. The change also shows the "joined" line for a chat nobody asked for, and for a second takeover. Two tests of it passed. The final code will be somewhat larger. Every budget holds, and the loader doesn't change.
- **The price is on the server.** Each read is a function call and three store reads today (the conversation twice, then its newest page). Reusing the first makes it two. With 100 visible chats at 15 seconds, that is 400 calls and 800 store reads a minute. On OpenAI Conversations they use no tokens but count toward the project's request limit. The docs must show this, and recommend your own store for a busy site.

**Why `false` isn't the default:** a person writes "Can I help?", the visitor sits reading, and never sees it.

### 6. Limits and abuse

- **`from: 1`:** the thread opens with the first message, as the maintainer asked. `from: 2` leaves out visitors who write once and go, and most simple bots.
- **`when({ bot, locale, identity })`** picks conversations, for example signed-in customers only. It has two seconds. A throw or a timeout means no thread, since the safe side here is to send nothing.
- **`handoff.available` isn't asked.** It decides whether a request can be answered; following needs nobody there.
- **New threads a day:** 5 per visitor or signed-in user, the same per IP, and 200 per bot. They are counted as handoffs are, with counters of their own, so mirrored threads never use up the requests. Past a limit the chat works as without the setting, and a request for a person still opens a thread.
- **What an attacker can reach:** 200 threads and 40 posts a minute, all after the turn limits, token budgets and human check that already apply. The team can turn the setting off without losing live chat.
- **Every visitor text** is escaped and quoted as T48 and T50 ask. A post now holds two voices, so each line of both is quoted in the plain `text` too, and the instructions' sentence about "Visitor" changes.

### 7. Deletion: askdare deletes its own posts, best effort

When the visitor, or an admin in the console, deletes a conversation:
- **`onDelete: 'delete'`:** the server reads the thread from the note, deletes the conversation, and then cleans Slack up after the response:
  1. The opening post is replaced with "This conversation was deleted." and its metadata removed ([`chat.update`](https://docs.slack.dev/reference/methods/chat.update)). It isn't deleted, because Slack doesn't document what then happens to the replies.
  2. The thread is read with `conversations.replies`, and each post of this app is deleted with [`chat.delete`](https://docs.slack.dev/reference/methods/chat.delete).
- **It needs no new scope** (`chat:write` and `channels:history`), and runs at about 50 deletions a minute. A long thread takes about a minute.
- **What it can't do:**
  - A bot token deletes only the bot's own posts. What the team wrote stays, quotes of the visitor included.
  - It isn't guaranteed. If Slack is down or the function ends, posts stay, and nothing retries. `onError` hears it. An outage in Slack never stops the conversation's own deletion.
- **"Start a new conversation" is a deletion** in askdare, so it clears the thread too. A team that wants to keep the threads sets `'keep'`: the thread then gets one line saying that the visitor deleted the conversation.
- **Retention (`sweep()`) doesn't reach Slack.** Stores return only the IDs of what they already deleted, so the thread is unknown by then. The docs ask for a matching retention on the Slack channel. That needs a paid plan; a free workspace deletes after 90 days or a year ([Slack's help](https://slack.com/help/articles/203457187-Customize-message-and-file-retention-policies)).

**Why not leave Slack alone, as live chat does today:** there the visitor asked for a person. Here they didn't, so "delete" should mean it as far as askdare can.

### 8. How it is built

- **A new note, `[askdare:mirror] <epoch ms> <target>`,** is appended once the thread is open. The next turn finds the thread through it: from the instance's memory, or by reading back, after the response, at most 1,000 items. It is copied forward in long conversations as the live note is. Its fixed sentence tells the model that the team can read the chat and may join, about 40 tokens.
  - A turn must accept this note when it lands between its writes, as it accepts a handoff's.
  - Two turns that both find no note open one thread: the opening is claimed once in the rate-limit store.
- **The port gains one optional method and two optional arguments,** so existing channels keep working. A bot with `mirror` and a channel without the method is refused at startup.

```ts
/**
 * Opens the thread that follows a conversation (with `ref`), posts a turn to it (with `target`),
 * or clears it after a deletion (`post.kind: 'deleted'`). Resolves to the target.
 */
mirror?(
  post: MirrorPost,
  options: { ref?: string; target?: string; signal: AbortSignal },
): Promise<string>;
```

  - `open()` gets `live.target`, for a request in a thread that exists.
  - `close()` learns whether the thread goes on, for the closing line.
  - `LiveEvent` gains `{ kind: 'join' }`, for ✋.
- **Joining needs no stored state.** The reference proves the thread belongs to the conversation, and the `live` note carries the target from there on.

**Why not** keep the thread in the resume token: the client could present an older token, and the inbound side and deletion can't read it. **Why not** a table of threads: askdare has no database.

## A prototype before the decision?

**Not for the decision.** The parts that were uncertain in the code are settled above: the size is measured, and the takeover's race is known, with its fix. None of the settled questions depended on more code.

**But m0 comes before the build:** about an hour in a real workspace, for what Slack doesn't document. It sets constants and defaults, not the design:
- Do thread replies count toward the channel's limit, and how large a burst passes? If 40 a minute fails, the default drops, or `'first'` becomes the default.
- Does a `429` in one channel stop posts in another?
- Does the app get events for its own posts?
- Does a post with two quotes near 4,000 characters pass and read well?
- How fast can a thread of 50 posts be deleted?

## Build tasks, in order

Paths are under `packages/askdare/src/` unless they start with another folder. Tests go beside the files they cover. `packages/askdare/api/askdare.api.txt` is generated: each task that changes the public API writes it again, and tasks that run side by side regenerate it on merging.

| Task | Waits for | Owns |
| --- | --- | --- |
| **m0** Slack live check | the maintainer | `spikes/slack-mirror/` |
| **m1** settings, port, note, reference | m0, l2 | `bot/define-bot.ts`, `handoff/live.ts`, `conversations/handoff-notes.ts`, `security/tokens.ts`, `limits/limits.ts`, `testing/memory-live-channel.ts` |
| **m2** posts after each turn | m1, g4, g8 | a new `server/mirror.ts`, `server/stream-turn.ts`, `server/handoff.ts`, `server/handler.ts`, `turn/item-turn.ts` |
| **m3** taking over | m2 | `server/live.ts`, `conversations/history.ts` |
| **m4** the chat | m1; can run beside m2 and m3 | `chat/store.ts`, `chat/reducer.ts`, `chat/config.ts`, `server/public-config.ts`, `i18n/`, `docs/texts.md` (generated), `BUDGETS.md` if a budget rises |
| **m5** Slack | m1; can run beside m2 to m4 | `packages/askdare-slack/` |
| **m6** deletion | m3, m5 | `server/handler.ts` (`deleteOwned`), `server/mirror.ts` |
| **m7** docs, threat model, review | m4, m6, d1 | `docs/` (`handoff.md`, `configuration.md`, `privacy.md`, `costs.md`, `protocol.md`, `live-testing.md`, ADR-0006, ADR-0044), `THREAT_MODEL.md`, `llms.txt`, `skills/askdare/SKILL.md`, `packages/askdare-slack/README.md`, `ROADMAP.md` |

**Files shared with l1, l2 and the 0.10 tasks.** Some waits are indirect:

| Task | Shares | So it comes after |
| --- | --- | --- |
| m1 | `bot/define-bot.ts`, `handoff/live.ts` | l2, which itself waits for l1, g3 and g7. g2 comes before g7 |
| m1 | `conversations/handoff-notes.ts` | g3, which changes how notes are placed and worded |
| m2 | `server/handler.ts` | g2, g7, g8, in that order. If g8 slips to a later release, m2 waits for g7 only, and g8 then comes after m6 |
| m2 | `turn/item-turn.ts`, the turn loop | g3 and g4 |
| m2, m3 | `server/handoff.ts`, `server/live.ts` | l2 |
| m5 | `packages/askdare-slack/` | l1 and l2 |
| m7 | the docs and the threat model | d1 |

The studio's bot source port also changes `server/handler.ts`, so it can't run beside m2 or m6.

**What each task must show:**
- **m0:** `FINDINGS.md` answers the five questions above, and this ADR is amended where a constant or a default changes.
- **m1:** every option's range and both startup refusals are tested. Without the setting nothing changes.
- **m2:** input and output checks, a failed turn, each limit, both `whenBusy` values, `from`, `when`, `identity`, a request in a mirrored conversation, two turns at once, `doctor`'s warning, no content in a log. It also saves the repeated store read of `POST /live` (decision 5).
- **m3:** a reply during an answer, a second takeover, a reply after 30 days, a reload, and `messages: 'first'` with the rest following through l2's method, on each store the repository tests.
- **m4:** the reads start and stop as decided, also with `checkSeconds: false`; the "joined" line; the notice in seven languages.
- **m5:** opening, turns, a request in the same thread, `people`, both `takeOver` values, a `429`, the 4,000 characters and the clean-up, against the fake Slack.
- **m6:** both `onDelete` values, from the visitor and from the console. A failure in Slack never stops a deletion.
- **m7:** each option in one table with its default and range, and the consent text of decision 1 if ADR-0050 has landed by then.

m1 to m4 and m6 need a minor changeset for `@boldare/askdare`, and m5 one for `@boldare/askdare-slack`.

**Only the maintainer can do these:**
- **m0:** provide a Slack test workspace with the app installed, a public test channel and the bot token and signing secret in the environment, and agree to test posts and deletions there. The checks themselves can be scripted. Reading the posts in Slack, on a computer and a phone, is the maintainer's.
- **After m0:** accept any changed constant or default.
- **m4:** approve the notice's wording in the seven languages. The bytes measured so far need no approval; more than 1 KiB in one bundle would (ADR-0049).
- **m7:** run `/security-review`, and try the whole path live: a takeover during an answer, ✋, ✅ and a deletion, with a second person in the channel for `people`.

## Consequences

- **A team can watch its bot and step in,** with one line of configuration and no new scope in Slack.
- **Every mirrored conversation is personal data in a second system,** readable by everyone in the channel, under Slack's retention. The docs start with that.
- **More requests:** one Slack call per turn, and by default up to four `POST /live` a minute per visible chat.
- **A thread can have gaps** above the limit. It is a view of the conversation, not its record.
- **A reply is public to the visitor,** which people may forget in a thread they only watch. `takeOver: 'reaction'` exists for that.
- **ADR-0044's request path doesn't change** for a bot without the setting.
- **New public API:** `handoff.live.mirror` and its types, `LiveChannel.mirror` with `MirrorPost`, the `join` event, `live.target`, `slackLiveChannel`'s `takeOver` and `people`, the text `handoff.mirrored`, and the seconds in the public configuration.

## Alternatives considered

- **The admin console instead of Slack.** It already shows every conversation, and 0.16 plans live chat there. It suits review better, but nobody is told there that a conversation is going on.
- **`onTranscript` posting to Slack.** It works today, in the app's own code, for a team that only wants to read. It can't take over. The docs should mention it.
- **One message per conversation, updated in place.** [`chat.update`](https://docs.slack.dev/reference/methods/chat.update) has its own limit of about 50 a minute and 4,000 characters, so a longer chat doesn't fit.
- **A channel per conversation.** It floods the workspace and needs more scopes.
- **A queue in Upstash** for posts above the limit. Something would have to empty it between requests.

## Out of scope

Reading along without Slack, a live view of the answer while it streams, files, internal notes in `'reply'` mode, spreading one bot over several channels, choosing the thread's content per visitor, and HubSpot or Zendesk.

## Settled with the maintainer

Accepted on 2026-12-25 with every recommended default. The other answers stay available as options.
1. **Full texts by default:** `messages: 'all'`. `'first'` puts less data in Slack.
2. **Any reply takes over by default:** `takeOver: 'reply'`. `'reaction'` is safer when a team discusses in threads.
3. **The visitor is told by default, and a site may turn that off,** with a warning from `doctor`.
4. **A deletion clears the thread by default:** `onDelete: 'delete'`, although "Start a new conversation" then clears it too.
5. **An open page looks every 15 seconds by default:** `checkSeconds: 15`.
6. **When it is built:** after l2, in 0.10 if there is time before its release, otherwise in 0.11 beside consent, whose text it changes.
