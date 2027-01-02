# @boldare/askdare-slack

## 0.2.0

### Minor Changes

- 9fb7455: After a live chat that nobody joined, a bot can offer its form for a message, its words and its link. `handoff.unavailable.afterMissed` in `defineBot` turns it on. It needs `handoff.live` and something to offer, and it is off by default. Without it, nothing changes.
  
  Once a request has waited `waitMinutes` and nobody joined, the server stores the offer with the chat's `missed` note. askdare's chat shows it right after the line that says nobody could join, and so does a reload. A visitor who already left an email with the request gets the words and the link without the form. The `message` and `link` functions get the request's language and no identity.
  
  The message goes where a message left while nobody is available goes. With `onLead`, its source has `why: 'missed'` and `missedId`, the `id` of the request nobody joined. Without `onLead`, `onHandoff` gets it with `available: false`, an `id` of its own and `missedId`. It doesn't count as another handoff. The email and Slack texts of such a report name the missed chat's handoff ID.
  
  New: `afterMissed` on `HandoffUnavailable`, `missedId` and `why: 'missed'` on `ChatLeadReport`, `missedId` on `ChatHandoffReport`, and `afterMissed` in `ChatConfig.handoffUnavailable`, which a bot with the option now gets also without the button. Code that switches over every value of `why` needs a case for `'missed'`.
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
- 7851f70: New `slackAvailability()`: live chat only while people you choose are active in Slack. It returns a function for a bot's `handoff.available`. While none of them is active, the chat offers what it offers when nobody is available: the bot's form as a message to leave, or the `unavailable` text.
  
  ```ts
  defineBot({
    // …
    handoff: {
      form: 'handoff',
      live: true,
      available: slackAvailability({
        token: process.env.SLACK_BOT_TOKEN ?? '',
        people: ['U0123ABCD', 'U0456EFGH'],
      }),
    },
  });
  ```
  
  - `people`: 1 to 20 Slack member IDs, or a function of the bot's ID that returns them.
  - `doNotDisturb`: `'ignore'` (default) or `'unavailable'`, which doesn't count a person inside their notification schedule. Needs the `dnd:read` scope.
  - `whenUnknown`: `'unavailable'` (default) or `'available'`. The answer when nobody is known to be active and Slack failed or was too slow.
  - `cacheSeconds`: 10 to 600, default 60. How long each person's answer is kept.
  
  It asks Slack's `users.getPresence` for each person, which needs the `users:read` scope. Reinstall the Slack app after adding a scope. A setup mistake such as a missing scope is logged once per Slack error code, without the token or anyone's ID. Bots without it behave as before.
- cbb4fae: Replies written in the admin console show in the chat's Slack thread (ADR-0055). `slackLiveChannel()` now implements the live channel's optional `post()`. When a chat lives in Slack and a colleague answers it from the console, askdare stores the reply and then posts it to the thread, so the team in Slack reads both sides.
  
  - The post is the bold label "From the admin console" over a quote with the reply as typed. For a bot with `handoff.live.names`, the label names the colleague: "From the admin console, by Anna Kowalska". Notifications show one line that starts with the label.
  - Nothing in it is parsed. A `<!channel>` or `<@U…>` in the reply notifies nobody, and nothing is linked or unfurled. Markdown marks show as typed. No such post starts with "Visitor", so the thread's instructions still hold.
  - A post that would pass Slack's 4,000 characters once escaped and labelled is cut and ends with "…".
  - A `429` gets one retry after its `Retry-After`, as the visitor's messages do. If the post fails, the reply still reaches the visitor, and `onError` hears the error's class name.
  - A ✅ on the post ends the chat, as on any message in the thread. Slack's event for the post is ignored, so the visitor never gets the reply twice.
  - No new option and no new Slack scope. It needs `@boldare/askdare` 0.10, which calls `post()`, and its peer range on core says so. `askdare doctor` no longer warns that the Slack thread won't show the console's replies.

### Patch Changes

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

- 05970b4: New package `@boldare/askdare-slack`: a live channel for handoff and live chat in a Slack thread (ADR-0044, decision 8). Pass `slackLiveChannel({ token, signingSecret, channel, names?, avatars? })` as `liveChannel` in `createChatHandler`, and create your own internal Slack app from the manifest in the README.
  
  - Each request for a person is posted to `channel` (a channel ID, or a function of the bot's ID) as plain text, with the report's fields and the content the bot's `content` allows, within 4,000 characters. With live chat, its metadata carries askdare's encrypted reference, the thread gets the instructions, and the visitor's messages follow in the thread. A bot without live chat gets the same post, one-way.
  - Your team replies in the thread, and a ✅ on any message of the thread ends the chat. Slack calls `POST <basePath>/handoff/slack`: every request is verified by its signature (HMAC-SHA256 over the raw body, in constant time) and a five-minute window, and a reply counts only in a thread whose request this app posted. Slack's retries are applied once.
  - In the request, every line the visitor or the model wrote starts with `>`, so it can't pass for another part of it, and the contact details say they weren't verified.
  - The visitor's messages show as a quote under "Visitor", and start with "Visitor:" in notifications, so your team can always tell them from the add-on's own sentences, which never start that way; the instructions in the thread say so. They are plain text with no `link_names` and no unfurling, so a typed `<!channel>` notifies nobody. A person's reply keeps its formatting: Slack's bold, italic, strikethrough, code, quotes, lists, line breaks and links (http(s) and mailto) become the Markdown the chat renders, mentions become plain text, and everything else that Markdown or HTML would read shows as typed. It goes through the chat's sanitizer. Files get an answer in the thread and aren't forwarded.
  - With `names: true` and the `users:read` scope, each person's full name (or, without one, their display name) is read once an hour and shown for bots with `handoff.live.names`.
  - With `avatars: true` (default `false`) and the `users:read` scope, each person's Slack picture (its 72 px size) is read with the same `users.info` call and hour as their name and shown next to their replies, for a bot with `handoff.live.names`, in place of their initials. Only pictures on Slack's own servers (`*.slack-edge.com`) are sent; Slack's default Gravatar pictures are left out. The visitor's browser loads the picture from Slack, which then sees the visitor's IP address: turn it on when your privacy notice covers it. A chat in your own page with its own Content Security Policy needs `img-src https://*.slack-edge.com`.
  - A `429` gets one retry after `Retry-After` within the call's ten seconds. It logs only a setup mistake that makes replies do nothing, such as a missing scope, once per Slack error code; its warning and errors carry no token, secret, channel or message text. It has no dependencies.
  
  See [Handoff to a person](https://askdare.vercel.app/docs/handoff#slack).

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
