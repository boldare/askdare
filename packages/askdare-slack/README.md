# @boldare/askdare-slack

A live channel for [`@boldare/askdare`](https://www.npmjs.com/package/@boldare/askdare): each request for a person opens a thread in a Slack channel, your team chats with the visitor from that thread, and a ✅ on any message in it ends the chat.

**[askdare website and docs](https://askdare.vercel.app)** · [GitHub](https://github.com/boldare/askdare/tree/main/packages/askdare-slack)

When a visitor asks for a person, or the bot hands over, a bot with live chat (`handoff.live`) passes the request to its live channel ([Live chat](https://askdare.vercel.app/docs/handoff#live-chat)). `slackLiveChannel()` is that channel for a team on Slack ([ADR-0044](https://github.com/boldare/askdare/blob/main/docs/adr/0044-live-chat.md), decision 8):

- **The request** is posted to your channel as plain text, with the reason, the contact details and the content the bot allows. Its thread is the chat.
- **The visitor's messages** arrive in the thread while the bot stays silent.
- **Your team replies in the thread**, and each reply shows in the visitor's chat within a few seconds, labelled "Team" (or the person's name with `names`, and their Slack picture with `avatars`), with Slack's formatting.
- **Replies written in the admin console** (`admin.console.live` in `@boldare/askdare`) show in the thread too, so the team in Slack reads both sides.
- **A ✅ reaction on any message in the thread** ends the chat, and the bot answers again.

A bot without live chat gets the same post, one-way: the team then writes to the visitor by email.

The add-on calls Slack's Web API over `fetch` and checks Slack's signatures with `node:crypto`. It has no dependencies and no Slack SDK. Each team creates its own internal Slack app from the [manifest below](#set-up-slack); there is no Marketplace app.

## Install

```bash
npm install @boldare/askdare-slack
```

## Use

```ts
// askdare.config.ts
import { defineBot } from '@boldare/askdare';

export const bots = [
  defineBot({
    id: 'support',
    // …
    handoff: {
      form: 'handoff',
      content: 'summary', // what the team sees in the request (ADR-0030)
      limits: { perConversation: 2 },
      live: true, // or { waitMinutes, idleMinutes, names, limits }
    },
  }),
];
```

```ts
// app/api/chat/[...path]/route.ts
import { createChatHandler } from '@boldare/askdare/next';
import { slackLiveChannel } from '@boldare/askdare-slack';
import { bots } from '../../../../askdare.config';

export const maxDuration = 300;

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  liveChannel: slackLiveChannel({
    token: process.env.SLACK_BOT_TOKEN ?? '',
    signingSecret: process.env.SLACK_SIGNING_SECRET ?? '',
    channel: process.env.SLACK_HANDOFF_CHANNEL ?? '', // a channel ID, such as C0123456789
  }),
});
```

Slack calls your app at `POST <basePath>/handoff/slack`, `https://your-site.example/api/chat/handoff/slack` with the default base path. The options are checked when the route loads: a wrong one throws a `TypeError` that names it, and no request is made until the first handoff.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `token` | required | The app's bot token, `xoxb-…`. A user token (`xoxp-…`) is refused: its posts would look like a person's and come back as replies. |
| `signingSecret` | required | The app's signing secret. It is how the add-on knows a request comes from Slack. |
| `channel` | required | A channel ID such as `C0123456789`, not the channel's name. Or a function of the bot's ID, for a channel per bot: `(bot) => (bot === 'sales' ? 'C0SALES' : 'C0SUPPORT')`. |
| `names` | `false` | Reads each person's full name (or, without one, their display name) with `users.info`, which needs the `users:read` scope, and keeps it for an hour. The chat shows it only for a bot with `handoff.live.names`; otherwise it says "Team". |
| `avatars` | `false` | Reads each person's Slack picture (its 72 px size) with the same `users.info` call, scope and hour. The chat shows it only for a bot with `handoff.live.names`, in place of the person's initials. See [Pictures](#pictures). |

## Set up Slack

1. **Create the app from a manifest.** At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**, pick your workspace, and paste this, with your own Request URL:

   ```yaml
   display_information:
     name: Website chat
     description: Visitors' requests for a person, from the website chat.
   features:
     bot_user:
       display_name: Website chat
       always_online: false
   oauth_config:
     scopes:
       bot:
         - chat:write
         - channels:history
         - reactions:read
         # - groups:history   # instead of channels:history, for a private channel
         # - users:read       # only with names, avatars or slackAvailability
         # - dnd:read         # only with slackAvailability's doNotDisturb: 'unavailable'
   settings:
     event_subscriptions:
       request_url: https://your-site.example/api/chat/handoff/slack
       bot_events:
         - message.channels
         - reaction_added
         # - message.groups   # instead of message.channels, for a private channel
     org_deploy_enabled: false
     socket_mode_enabled: false
     token_rotation_enabled: false
   ```

   - **The fewest scopes:** `chat:write` posts the requests and the visitor's messages, `channels:history` (or `groups:history`) reads a request's metadata once per thread and finds the thread of a message that gets a ✅, and `reactions:read` hears the ✅. Add `users:read` only with `names: true`, `avatars: true` or [`slackAvailability`](#only-while-your-team-is-available), and `dnd:read` only with its `doNotDisturb: 'unavailable'`.
   - **Socket Mode stays off:** it needs a process that runs all the time, which serverless hosts don't have. Slack calls the Request URL instead.
   - **Token rotation stays off:** the add-on takes one long-lived bot token.
2. **Install it** to the workspace (**Install App**), and copy the **Bot User OAuth Token** (`xoxb-…`) into your app's environment as `SLACK_BOT_TOKEN`. Copy the **Signing Secret** (**Basic Information**, App Credentials) as `SLACK_SIGNING_SECRET`. Never put either in code or in a client bundle.
3. **Invite the app to the channel:** in Slack, `/invite @Website chat` in the channel. Copy the channel's ID (the channel's details, at the bottom) as `SLACK_HANDOFF_CHANNEL`.
4. **Deploy, then verify the Request URL.** Slack checks the URL with a signed challenge, which the route answers only once the deployment has the signing secret. In the app's settings, **Event Subscriptions**, the Request URL must show **Verified**; press **Retry** after a deploy if it doesn't.
5. **Check it:** `npx @boldare/askdare doctor` lists "Live chat is on, through the live channel slack". Then press **Talk to a person** in the chat.

## Only while your team is available

`slackAvailability()` returns a function for a bot's `handoff.available` ([Office hours](https://askdare.vercel.app/docs/handoff#office-hours)). Name the Slack people who answer chats. While none of them is active in Slack, the chat offers what it offers when nobody is available: the bot's form as a message to leave, or the `unavailable` text. It works for one-way requests too.

```ts
// askdare.config.ts
import { defineBot } from '@boldare/askdare';
import { slackAvailability } from '@boldare/askdare-slack';

export const bots = [
  defineBot({
    id: 'support',
    // …
    handoff: {
      form: 'handoff',
      live: true,
      available: slackAvailability({
        token: process.env.SLACK_BOT_TOKEN ?? '',
        people: ['U0123ABCD', 'U0456EFGH'],
      }),
    },
  }),
];
```

- **A member ID:** in Slack, open the person's profile, choose **⋯**, then **Copy member ID**. It starts with `U` (or `W` in an Enterprise Grid org).
- **The scope:** `users:read`, plus `dnd:read` for `doNotDisturb: 'unavailable'`. Add it to the manifest and reinstall the app. The same bot token as `slackLiveChannel` works.
- **The options are checked** when `slackAvailability()` is called: a wrong one throws a `TypeError` that names it, and quotes no value.

To combine it with office hours, call it inside your own `available`:

```ts
const teamInSlack = slackAvailability({ token: process.env.SLACK_BOT_TOKEN ?? '', people: ['U0123ABCD'] });

defineBot({
  // …
  handoff: {
    form: 'handoff',
    live: true,
    // isOfficeHours as in the docs' Office hours section.
    available: async (context) => isOfficeHours() && (await teamInSlack(context)),
  },
});
```

| Option | Default | Range | What it does | Scopes and calls |
| --- | --- | --- | --- | --- |
| `token` | required | `xoxb-…` | The app's bot token. A user token is refused. | |
| `people` | required | 1 to 20 member IDs, or a function | The people who answer chats. A function gets the bot's ID and returns its people, and what it returns is checked on each check. Each person is asked once, however often listed. | `users:read`, one `users.getPresence` per person |
| `doNotDisturb` | `'ignore'` | `'ignore'` or `'unavailable'` | `'unavailable'` doesn't count a person inside their notification schedule. | `dnd:read`, one `dnd.info` per person |
| `whenUnknown` | `'unavailable'` | `'unavailable'` or `'available'` | The answer when nobody is known to be active and a call failed or was too slow. | |
| `cacheSeconds` | `60` | 10 to 600, whole seconds | How long each person's answer is kept. | |

- **The answer:** `true` as soon as one person is active (and, with `doNotDisturb: 'unavailable'`, outside their schedule), without waiting for the others. `false` once everyone is known and nobody counts. When nobody counts and Slack failed or didn't answer in time, `whenUnknown` decides. `'available'` then lets requests through to your team, which suits a team that would rather miss nobody than show a form when Slack has trouble.
- **At most 1.5 seconds** a check, inside core's two. A `429` gets no retry here and counts as a failure.
- **Calls:** one `users.getPresence`, plus one `dnd.info` with Do Not Disturb, per person, per `cacheSeconds` and per server instance. Both are Tier 3, about 50 a minute per method and workspace. More instances mean more calls. One `slackAvailability()` shared by several bots shares its cache, so give them the same instance.
- **Slack marks a person away** after 10 minutes without activity in Slack, so someone reading elsewhere may count as away.
- **The mobile app:** Slack's API docs don't say whether activity in the phone app keeps a person active.
- **Do Not Disturb follows the notification schedule** only. Slack shows an app no pause that a person set by hand.

## In the thread

- **The request:** a plain-text message with the reason, who asked, the language and time, the handoff ID, the visitor's pseudonym, the signed-in user, the contact details, and the summary and messages when the bot's `content` adds them. Every line of the summary, of a message and of a field with more than one line starts with `>`, so nothing a visitor types can pass for another part of the request. The contact details are marked as typed by the visitor and not verified, unless they are only the signed-in user's address. The conversation's ID is not in it. A request longer than 4,000 characters leaves out the oldest messages first, so Slack never splits it. Its [message metadata](https://docs.slack.dev/messaging/message-metadata) holds `{ event_type: 'askdare_handoff', event_payload: { ref } }`: `ref` is a reference to the conversation, encrypted with your `CHAT_SECRET`.
- **The instructions,** first in the thread: "Reply in this thread to chat with the visitor. Only text reaches them: files, edits and deletions don’t. React with ✅ to any message here to end the chat. Every post here that starts with “Visitor” is the visitor’s, to its end; this app’s other posts are askdare’s."
- **The earlier messages,** for a bot with `handoff.live.wholeConversation` and `content: 'transcript'`: after the instructions, the conversation from its first message up to the first one the request shows, oldest first, so nothing is posted twice. Each post opens with a line of its own, such as "Earlier in this conversation (2 of 5):", never with "Visitor", and holds at most 4,000 characters. Each message in it is a blank line, its label (`Visitor:`, `Bot:`, or `Team:` for a person's message from an earlier chat) and its lines quoted with `>`, escaped as in the request, so a typed `<!channel>` stays text. A message that doesn't fit goes on in the next post under its label with "(continued)". The first post says how many older messages the bot's limits left out. If a post fails, askdare can't check that the chat is still open, or the 150 seconds run out while the posts go out, the thread's last word is "Earlier messages are missing here: the rest couldn’t be posted." If askdare can't read some older messages, it posts the ones it has, and the first post says that earlier ones were left out. If they run out while askdare still reads the conversation, before the add-on is called, nothing is posted. The instructions stay the same: no earlier post starts with "Visitor", so their rule still holds. A ✅ on an earlier post ends the chat too.
- **The visitor's messages,** each as a reply: the label **Visitor** over a quote with the text as typed, line breaks included. Slack draws the quote's bar beside every line, and the add-on's own sentences have none, so a visitor who types "The chat has ended…" can't pass it off as the add-on's. In notifications and for screen readers it is one line that starts with "Visitor:". A quote Slack refuses (it documents no size limit for one) is posted as that line. Nothing in it is parsed: a `<!channel>`, `@here` or `<https://…|label>` typed by a visitor stays text: nobody is notified, nothing is linked or unfurled, and `*`, `_`, `~` and backticks don't format.
- **Your replies** reach the visitor with Slack's formatting, as the Markdown the chat renders (below). Mentions become plain text (`@someone`, `#channel`, `@here`), and anything else that Markdown or HTML would read shows as typed. The chat renders it through its Markdown sanitizer, with its link allowlist. At most 4,000 characters each; a longer reply is cut at a line's end when one is near.
- **The admin console's replies,** each as a reply once askdare has stored it: the bold label **From the admin console** over a quote with the reply as typed, line breaks included. For a bot with `handoff.live.names`, the label names the colleague: **From the admin console, by Anna Kowalska**. In notifications it is one line that starts with "From the admin console". It is escaped and quoted as the visitor's messages are: a `<!channel>` in it notifies nobody, and its Markdown isn't converted to Slack's formatting, so `**`, `_` and backticks show as typed. A quote Slack refuses is posted as that line. A post that would pass 4,000 characters is cut and ends with "…". A `429` gets one retry after its `Retry-After`. If Slack refuses the post or its 10 seconds run out, the thread misses it, and the visitor still gets the reply. Slack's event for the post is ignored, so the visitor never gets it twice.
- **Files** don't reach the visitor: the add-on answers "Files don’t reach the visitor. Write your answer as text in this thread." Edits, deletions and other apps' posts are ignored. A reply also sent to the channel counts as a reply.
- **The end:** a ✅ (`:white_check_mark:`) on any message in the thread (the request, the instructions, the visitor's messages, your replies or the admin console's), by anyone in the channel. When the chat ends, the thread says why: you ended it, nobody wrote for `idleMinutes`, nobody joined within `waitMinutes`, or the visitor's conversation is gone. After that, replies in the thread reach nobody, and the first one is answered with the last of these sentences.
- **A one-way request** (a bot without `live`) has no metadata and no instructions; its last line says replies there don't reach the visitor, with the visitor's email if they left one.
- **A message left after a live chat nobody joined** (a bot with `handoff.unavailable.afterMissed` in an app with neither `onLead` nor `onHandoff`, where the message is posted one way) starts with "A visitor left a message after a live chat nobody joined." and names the missed chat's handoff ID on the line after its own, so your team can find that chat's thread.

### Formatting in replies

What Slack sends for a reply (its `mrkdwn`) becomes Markdown for the chat:

| In Slack | In the chat |
| --- | --- |
| `*bold*` | **bold** (`**bold**`) |
| `_italic_` | *italic* (`_italic_`) |
| `~strike~` | strikethrough (`~~strike~~`) |
| `` `code` `` | inline code |
| ```` ```code block``` ```` | a code block, on its own lines even when written mid-line |
| `> quote` | a block quote; `>>>` quotes the rest of the message |
| `• item`, nested `◦` and `▪` | a bulleted list, nested by indentation |
| `1. item` | a numbered list, when it starts at 1 or follows a list item |
| `<https://…\|label>` | a link, for http(s) and mailto only; any other address shows its label |
| `<https://…>` | the address as a link |
| `<@U…>`, `<#C…\|name>`, `<!here>` | `@name` or `@someone`, `#name` or `#channel`, `@here`, as plain text |
| A line break | a line break |
| `:emoji:` | as typed |

- **Formatting counts where Slack formats it:** the opening mark not after a letter or digit and before something other than a space, the closing one after something other than a space and not before a letter or digit, on one line. So `snake_case` and `2*3*4` stay as typed. Nothing is formatted inside code.
- **Everything else shows as typed:** characters that would be Markdown or HTML are escaped (`<b>`, `# heading`, `- item`, `[x](…)`, `|` tables, `&copy;`), a web address written as text isn't linked again, and leading spaces are dropped so nothing becomes a code block.
- **Slack's own escaping** (`&amp;`, `&lt;`, `&gt;`) is decoded once, so `<b>` typed in Slack shows as `<b>`.

## Security

- **Every request to the Request URL is verified:** the `X-Slack-Signature` HMAC-SHA256 over `v0:<timestamp>:<raw body>`, compared in constant time, and a timestamp within five minutes, before the body is parsed. Anything else gets a bare `401`, the URL challenge included. Bodies over 64 KB are refused.
- **Slack's retries are applied once:** askdare claims each `event_id` for 10 minutes in the limits store (use Upstash with several instances).
- **Only this app's requests count:** a reply or a ✅ is matched to a chat through the request message's metadata, read with `conversations.history` and kept per instance, and only when that message was posted by the app Slack names in the event (`api_app_id`). Another app that copies a reference into its own message gets nothing. A ✅ event names only the message it is on, so for a message whose thread the instance doesn't know (it didn't post it or see it as a reply), `conversations.replies` reads that message's thread once, the request first, under the same scope and the same check.
- **The app's own posts are skipped** (`bot_id`), as are other bots'.
- **Inert both ways,** as above: the visitor can't mention, link or format in Slack, nor pass their words off as the add-on's, and a person's text reaches the chat as sanitized Markdown. A reply from the admin console is escaped and quoted as the visitor's words are, and never starts with "Visitor".
- **Nothing private logged:** the add-on logs only a setup mistake ([Troubleshooting](#troubleshooting)), once per Slack error code, and its warning and errors carry a method, a status and Slack's error code at most, never the token, the secret or a message's text. The token goes in the `Authorization` header only.
- **What's left:** anyone in the workspace can read a request's metadata. With the signing secret too, they could write into that conversation as the team (`THREAT_MODEL.md`, T46). Keep the secret in your environment only. A leaked bot token can post wherever the app is a member. Everyone who can reply in the channel speaks to the visitor as your team, so use a channel that isn't shared with other organizations (Slack Connect).

## Limits and timing

- **Slack's three seconds:** the route answers Slack's events at once. A reply in a thread the instance hasn't seen yet costs one `conversations.history` call first, within about two seconds; if Slack doesn't answer it in time, or limits it, the route answers `503` and Slack sends the event again.
- **Rate limits:** `chat.postMessage` allows about one message per second per channel. A `429` gets one retry after its `Retry-After`, within the call's ten seconds; otherwise the visitor sees a delivery error and can send again. Internal apps keep Slack's Tier 3 for `conversations.history`; the 2025 limit of one request a minute applies only to commercially distributed apps outside the Marketplace.
- **The earlier messages** go at about one post a second, since Slack takes about one message a second per channel. The first goes at least a second after askdare hands them to the add-on, once it has read the conversation: soon after the chat opens for the button and the form, and after the turn ends for a chat the model opens. 100,000 characters take about 26 posts. The visitor's messages, your replies and other chats in the channel share that pace, so they can land between the earlier posts. Before each post the add-on asks askdare whether the chat goes on, and stops quietly once it has ended or the conversation is gone. A `429` gets one retry after its `Retry-After`, and the posting goes on. Everything has 150 seconds from the start: keep the route's `maxDuration` at least the bot's `turnTimeoutMs` plus 160 seconds. No new scope is needed.
- **No polling of Slack:** replies and ✅ arrive as events. `conversations.replies` is called only for a ✅ on a message whose thread the instance doesn't know, once per message and instance, with `limit: 1`; it has the same Tier 3 limit as `conversations.history` for internal apps.
- **`slackAvailability`** answers within 1.5 seconds, inside core's two, with one `users.getPresence` (and one `dnd.info` with Do Not Disturb) per person, per `cacheSeconds` and per instance, both Tier 3. See [Only while your team is available](#only-while-your-team-is-available).

## Troubleshooting

- **Replies or ✅ do nothing, and the server log says** `[askdare] slackLiveChannel: replies and ✅ in Slack are ignored until this is fixed: Slack refused conversations.history (missing_scope).` The app can't read the request message, so it can't tell which chat a reply belongs to. Add `channels:history` to the manifest's bot scopes, or `groups:history` for a private channel, and reinstall the app. The warning comes once per Slack error code and instance, and names nothing but the method, the code and a hint.
- **`not_in_channel` or `channel_not_found`** in that warning, or in a failed handoff: invite the app to the channel (`/invite @Website chat`), and check that `channel` is the channel's ID, not its name.
- **Nothing arrives at all:** check that the Request URL shows **Verified** in the app's **Event Subscriptions**, that it subscribes to `message.channels` (or `message.groups`) and `reaction_added`, and that the deployment has the right `SLACK_SIGNING_SECRET`: a request with a wrong signature gets a bare `401`, and Slack lists the failed deliveries there.
- **While `ASKDARE_DISABLED` is `true`,** the route answers `503`, so replies and ✅ don't reach the visitor. Slack sends each event again at once, after about 1 minute and after about 5 more, then gives up; write a lost reply again. If Slack turned the app's events off meanwhile, turn them on in **Event Subscriptions**.
- **A file in the thread** gets the answer that files don't reach the visitor, once per file, even when Slack sends the event again.
- **The chat always offers the form or says `unavailable` (or, with `whenUnknown: 'available'`, always lets requests through), and the server log says** `[askdare] slackAvailability: Slack's answers count as unknown until this is fixed, and whenUnknown decides when nobody is active: Slack refused users.getPresence (missing_scope). …` Add `users:read` to the manifest's bot scopes (and `dnd:read` for `doNotDisturb: 'unavailable'`), and reinstall the app. With `user_not_found`, check the member IDs in `people`. With `invalid_auth` or `token_revoked`, check the bot token. The warning comes once per Slack error code and instance, with the method, the code and a hint, never the token or anyone's ID.

## Pictures

By default a person's message shows their initials (or a person icon without a name). With `avatars: true` and a bot with `handoff.live.names`, it shows their Slack picture instead:

- **The visitor's browser loads the picture from Slack's servers** (`*.slack-edge.com`), so Slack sees the visitor's IP address and when they chatted. No referrer is sent. That is why it is off by default: turn it on when your privacy notice covers it.
- **Only pictures people uploaded** show: Slack's default pictures come from Gravatar, and the add-on leaves them out, so those people keep their initials. A picture that doesn't load gives way to the initials too.
- **The chat's iframe allows them:** with `avatars`, the channel lists `https://*.slack-edge.com` as its picture origin, and the embed page's `img-src` adds it for a bot with names. A chat you render yourself with `@boldare/askdare/react` on a page with its own Content Security Policy needs `img-src https://*.slack-edge.com` there.

## What leaves your app

What Slack receives and keeps under your workspace's retention: each request with the report's fields and the content the bot allows, the encrypted reference in its metadata, every message the visitor writes during a live chat, every reply written in the admin console with the colleague's name for a bot with `handoff.live.names`, and the closing sentences. With `handoff.live.wholeConversation`, the conversation's earlier messages too, the visitor's, the bot's and your team's, within the bot's limits. Deleting a conversation in askdare doesn't delete any of it from Slack. What the add-on reads from Slack: the request message once per thread and instance, the thread's first message for a ✅ on a message whose thread it doesn't know, and, with `names` or `avatars`, each person's profile names and picture address. With `avatars`, each visitor's browser loads the pictures from Slack. With `slackAvailability`, the chosen people's presence is read, and with `doNotDisturb: 'unavailable'` their notification schedule too. Slack gets only their member IDs, and the answers are kept in memory for `cacheSeconds` and never logged. See [Privacy](https://askdare.vercel.app/docs/privacy#live-chat).

## Try it in a free workspace

Maintainers test a release against a free Slack workspace with a public tunnel to a local app: see [Live testing](https://github.com/boldare/askdare/blob/main/docs/live-testing.md#the-slack-live-channel-in-a-free-workspace).
