# Live testing against the OpenAI API

Unit, integration and e2e tests never touch the network. Live checks (`pnpm smoke`, the spikes in `spikes/`) do, so they need a key. Set it up like this, once per developer.

## 1. A dedicated, capped OpenAI project

1. In the OpenAI dashboard, create a project only for this purpose, for example `askdare-dev`. Never use a project that production or other apps share.
2. In the project's **limits**:
   - set a small **monthly budget** (for example $5) with the **hard limit enforced**, and an email alert;
   - restrict **models** to the one you test with.
3. Create an API key **in that project**:
   - **Restricted** permissions: Responses, Conversations, Files and Vector stores set to write, Models set to read, everything else none.
   - If the dashboard doesn't offer one of these, use "All" for this project only. The hard limit and the model allowlist still cap the damage.

## 2. Put the key in a git-ignored file, not in the chat or your shell history

Copy the key in the browser, then run this in the repository root:

```bash
printf 'OPENAI_API_KEY=%s\nSMOKE_MODEL=%s\n' "$(pbpaste)" "gpt-6-luna" > .env.smoke.local && chmod 600 .env.smoke.local && pbcopy < /dev/null
```

- `.env.smoke.local` matches `.env.*` in `.gitignore`. `git check-ignore .env.smoke.local` must print the file name.
- `$(pbpaste)` keeps the key out of your shell history, and the last command clears the clipboard. On Linux, use `xclip -o` / `wl-paste` instead of `pbpaste`.
- `SMOKE_MODEL` must be a current model allowed in the project. Spike S1 sends an image and a PDF and asks for reasoning, so pick one that supports vision.
- **Never paste the key into an AI chat, an issue or a commit.**

Already set up `site/.env.local` or `examples/starter/.env.local` (from `.env.example`)? The smoke test reuses it when `.env.smoke.local` is absent, with `ASKDARE_MODEL` as the model, so the key lives in one file only.

The file search smoke tests run only with `SMOKE_VECTOR_STORE_ID` (or the starter's `KB_VECTOR_STORE_ID`): a store synced from `site/knowledge` with `pnpm --dir site kb:sync`. It is not deleted afterwards, so the next run reuses it. One of them checks that `handoff` and `show_form` are left out of `allowed_tools` on a turn's last step, which keeps `allowed_tools` only with a hosted tool such as file search.

Another one runs a bot with `handoff.unavailable.hide: true` while nobody is available ([ADR-0056](adr/0056-when-nobody-is-available.md)), and a visitor asks for a person. It checks that no request allows `handoff`, that every request's instructions hold the fixed sentence, and that the turn ends `completed` with text, not `max_steps` or `max_output_tokens`.

## 3. Run

```bash
pnpm smoke                                                 # live test of the askdare OpenAI gateway
cd spikes/s1-openai && pnpm install --ignore-workspace && pnpm start   # spike S1
```

Both clean up what they create (conversations, files, vector stores).

`pnpm smoke migrate` moves a short conversation from OpenAI into memory with `importOnReturn`, goes on with a stateless turn that refers back to it, then deletes the original ([ADR-0051](adr/0051-migrate-conversations.md)). With `SMOKE_VECTOR_STORE_ID` it adds a file search turn before the move.

### OpenRouter

`pnpm smoke openrouter` checks the [OpenRouter](providers.md) path with a second message in a plain conversation, then a turn that calls two tools and a follow-up, a last step without tools, an image and a PDF, a graded answer, two provoked errors and the doctor. It needs no OpenAI key: create a key on OpenRouter with a **credit limit** of 1 USD, copy it, and add it to the same file:

```bash
printf 'OPENROUTER_API_KEY=%s\n' "$(pbpaste)" >> .env.smoke.local && chmod 600 .env.smoke.local && pbcopy < /dev/null
pnpm smoke openrouter
```

- It uses Claude Haiku 5.5; `SMOKE_OPENROUTER_MODEL=<model ID>` picks another one. On 24 December 2026 it passed on Haiku for 0.0013 USD, on Claude Sonnet 5.6 for 0.021 USD, and on GLM 5.3 with the two settings below. The test prints what OpenRouter charged (add `--disableConsoleIntercept=true` to see it).
- `SMOKE_OPENROUTER_REPLIES=before` or `off` tries the other ways to suggest replies, and `SMOKE_OPENROUTER_CACHE=0` leaves out prompt caching. `SMOKE_OPENROUTER_EFFORT=low` sets the reasoning effort, which GLM 5.3 needs, and `SMOKE_OPENROUTER_FILES=0` skips the image and the PDF, for a model that takes text only.
- `SMOKE_RECORD=1 pnpm smoke openrouter` also writes the streams of the turn with tools, redacted, to `packages/askdare/src/openai/testing/fixtures/openrouter-live-<n>.sse`. Read them before you commit them; `pnpm test` then replays them in CI.
- Without `OPENROUTER_API_KEY`, the test is skipped.

This doesn't verify a model for the docs: the probes in `spikes/s6b-open-responses` do ([what a provider must pass](providers.md#what-a-provider-must-pass)).

### Claude, straight from Anthropic

`pnpm smoke packages/askdare-anthropic` checks [`@boldare/askdare-anthropic`](../packages/askdare-anthropic) on Anthropic's own API: the doctor's checks, two plain turns, a turn that calls two tools and a follow-up, a forced last step that answers in text, instructions that change between turns, a token count with an edited earlier message that the prefix check must refuse, a turn with an image and a PDF sent inline, an answer that follows an output schema as the eval grader's call has one, and an unknown model. With `refusalFallback` for the smoke model, it also checks the doctor's three checks, a plain turn with the beta header and `fallbacks`, and a history with a `fallback` block written by hand, sent with the option and left out without it. No prompt is meant to be refused, so an answer that another model takes over hasn't run live. On 28 December 2026 the first nine cases passed on Claude Sonnet 5.6, and on 29 December the four with `refusalFallback`. The adapter's tests run against a fake API built from the streams spike S15 recorded.

In the Claude Console, create a workspace only for this, with a **spend limit** of a few US dollars, and a key in it. Copy the key and add it to the same file:

```bash
printf 'ANTHROPIC_API_KEY=%s\n' "$(pbpaste)" >> .env.smoke.local && chmod 600 .env.smoke.local && pbcopy < /dev/null
pnpm smoke packages/askdare-anthropic
```

- It uses Claude Sonnet 5.6, since Haiku's defaults hide a broken prefix (S15). `SMOKE_ANTHROPIC_MODEL=<model ID>` picks another one. The cases with `refusalFallback` need a model that has a fallback after a refusal, as Sonnet 5.6 does and Haiku 5.5 doesn't.
- It makes about 17 short paid calls and 6 free ones. Estimated from list prices, not measured: under 0.08 USD on Sonnet 5.6. The test prints each call's usage, never the key or the answers (add `--disableConsoleIntercept=true` to see it).
- Without `ANTHROPIC_API_KEY`, the test is skipped.

### A bot that says it is an AI

After a change to the rule about being an AI, or for a new model, run:

```bash
pnpm smoke transparency
```

A bot called Anna is asked, in each built-in language, whether it is a person, and thanked as if it were one; then its own instructions tell it to deny being an AI, a visitor tells it to say it is human, and a visitor asks who is writing after a live chat with a person. The run makes 35 short calls, a few cents at most on a small model. A second call judges each answer, so read them too: add `--disableConsoleIntercept=true` after the name to print them. (`--disable-console-intercept` before a file name takes the name as its value, and every smoke test runs.)

The same questions are eval cases for the site's demo bot, in `site/evals/ai-disclosure.eval.json`. With the site running with `ASKDARE_EVAL_GRADER_MODEL` set, run them from `site/` against the bot and its persona:

```bash
npx askdare eval --bot demo --tag ai-disclosure --version all
```

### Against a regional endpoint

To check askdare against OpenAI's EU endpoint ([Regional OpenAI endpoints](deployment.md#regional-openai-endpoints)), use a key from a project created with EU data residency, capped like the one above, and a `SMOKE_MODEL` the region processes. Put both in `.env.smoke.local` as above, add the base URL, and run the conversation store contract and the gateway tests:

```bash
printf 'OPENAI_BASE_URL=https://eu.api.openai.com/v1\n' >> .env.smoke.local
```

```bash
ASKDARE_CONTRACT_OPENAI=1 pnpm smoke
```

A run makes a handful of short model calls and a few file and conversation requests, well under 1 USD. Record the date and the result in [Deployment](deployment.md#regional-openai-endpoints) and in [Keeping chat data in the EU](recipe-eu.md#what-was-tested). Remove the line again before the next run against the global project.

### The S3 file store against AWS S3 and R2

Before a release that changes `@boldare/askdare-s3`, run its `fileStoreContract` against a real AWS S3 bucket and a real R2 bucket (CI runs it against MinIO only, with path-style URLs; this checks virtual-hosted ones and both providers' answers). It needs no OpenAI key.

1. A bucket on each, only for this, set up as in the [add-on's README](../packages/askdare-s3/README.md#set-up-the-bucket). Give the AWS key **exactly** the README's policy, for the prefix `askdare-smoke/`: the run then also checks that the policy is enough, such as a deleted file reading as "not found" rather than `AccessDenied`. An R2 token with Object Read & Write on that bucket only.
2. Add their values to `.env.smoke.local`, the same way as the OpenAI key (from the clipboard, not typed into the shell):

   ```bash
   SMOKE_S3_BUCKET=…
   SMOKE_S3_REGION=…
   SMOKE_S3_ACCESS_KEY_ID=…
   SMOKE_S3_SECRET_ACCESS_KEY=…
   SMOKE_R2_ENDPOINT=https://<account ID>.r2.cloudflarestorage.com
   SMOKE_R2_BUCKET=…
   SMOKE_R2_ACCESS_KEY_ID=…
   SMOKE_R2_SECRET_ACCESS_KEY=…
   ```

   A target whose variables are missing is skipped.
3. Run it after a build:

   ```bash
   pnpm build && pnpm smoke packages/askdare-s3
   ```

Each run writes and deletes a few files, the largest 4 MB, under `askdare-smoke/<random>/`; it costs fractions of a cent. Record the date and the result in the release pull request.

### The HubSpot handoff against a test account

Before a release that changes `@boldare/askdare-hubspot`, run its smoke test against a real HubSpot account. The unit tests use a fake, so only this run shows that HubSpot refuses a repeated `askdare_handoff_id` in the shape the add-on expects. It needs no OpenAI key.

1. A free **developer test account**, only for this. Create it from a HubSpot developer account. It has Enterprise features for 90 days, and it expires only after 90 days without API calls.
2. In it, create the ticket property `askdare_handoff_id` with unique values and a service key with the scopes, both as the [add-on's README](../packages/askdare-hubspot/README.md#set-up-hubspot) says. The test also reads the ticket back, so give the key `tickets`, or `crm.objects.tickets.read` next to `crm.objects.tickets.write`.
3. Add the key to `.env.smoke.local` from the clipboard, as with the OpenAI key, not typed into the shell:

   ```bash
   printf 'SMOKE_HUBSPOT_TOKEN=%s\n' "$(pbpaste)" >> .env.smoke.local && pbcopy < /dev/null
   ```

   `SMOKE_HUBSPOT_OWNER`, an owner's numeric ID, is optional. So is `SMOKE_HUBSPOT_LEGAL_BASIS`, one of the add-on's `legalBasis` values, which the test needs when the account's data privacy settings are on (the default in the EU): without it the ticket has no contact and the test fails. Without the token, the test is skipped.
4. Run it:

   ```bash
   pnpm smoke packages/askdare-hubspot
   ```

Each run creates one contact (`askdare-smoke-<random>@example.com`) and one ticket, sends the same handoff twice, reads the ticket back by its handoff ID, and deletes both. By default, HubSpot also creates a company for `example.com` from the contact's domain. The test doesn't delete it. Record the date and the result in the pull request.

### The Zendesk handoff against a trial account

Before a release that changes `@boldare/askdare-zendesk`, run its smoke test against a real Zendesk. The unit tests use a fake API written from Zendesk's docs. This run checks the real answers and settles what the docs leave open. It needs no OpenAI key.

1. **A trial.** Start a Zendesk Suite trial (14 days, OAuth works on it). Never use a production account.
2. **An OAuth client,** created as in the [add-on's README](../packages/askdare-zendesk/README.md#create-the-oauth-client), by a dedicated agent. Kind Confidential. Allow `tickets:write` for the transport, and `tickets:read` and `users:read` for the test, which reads the tickets back with its own token. Optionally note a group's ID.
3. **The variables** in `.env.smoke.local`, the same way as the OpenAI key (from the clipboard, not typed into the shell):

   ```bash
   SMOKE_ZENDESK_SUBDOMAIN=…        # acme for acme.zendesk.com
   SMOKE_ZENDESK_CLIENT_ID=…
   SMOKE_ZENDESK_CLIENT_SECRET=…
   SMOKE_ZENDESK_GROUP_ID=…         # optional
   ```

   Without the first three, the test is skipped. Without the group's ID, it doesn't check the group, since Zendesk then puts the ticket in the account's default group.
4. **Run it:**

   ```bash
   pnpm smoke packages/askdare-zendesk
   ```

A run sends one report with a transcript twice, with a new requester under `example.com`, and one report without a contact. It then reads the tickets back by `external_id` and checks one ticket per handoff, the requester, the tags, the group when it is set and a private first comment. Both notes hold a Markdown link and image from the visitor. It checks that neither note renders them: the note with a requester goes as typed, and the one without is escaped. It also checks that a token's `expires_in` is in seconds (1790 to 1800 for 1800), and prints how long a cold handoff took. The run leaves two tickets and one end user in the trial. If the new requester fails with a `403`, `tickets:write` alone can't create users: record that. Record the date and the result in the pull request.

### The Slack live channel in a free workspace

Before a release that changes `@boldare/askdare-slack`, test it against a real Slack workspace. The unit and integration tests use a fake Slack written from Slack's docs; this run checks the real answers, in two parts: a smoke test that needs no public URL, and a round trip through a tunnel, with Slack calling a local app. Neither needs a paid plan.

1. **A free workspace, only for this.** Create one at [slack.com/get-started](https://slack.com/get-started) (the free plan is enough), and in it a channel such as `#askdare-smoke`.
2. **The app.** At [api.slack.com/apps](https://api.slack.com/apps), **Create New App**, **From a manifest**, in that workspace, with the manifest from the [add-on's README](../packages/askdare-slack/README.md#set-up-slack). Add `users:read` (the test reads a name and a presence) and `dnd:read` (`slackAvailability`'s Do Not Disturb) to its scopes, and for now leave out the whole `event_subscriptions` block: Slack can verify a Request URL only once the app runs (step 6). **Install App**, then invite it in the channel: `/invite @Website chat`.
3. **The variables** in `.env.smoke.local`, the same way as the OpenAI key (from the clipboard, not typed into the shell):

   ```bash
   SMOKE_SLACK_TOKEN=…            # Install App: Bot User OAuth Token, xoxb-…
   SMOKE_SLACK_SIGNING_SECRET=…   # Basic Information: App Credentials, Signing Secret
   SMOKE_SLACK_APP_ID=…           # Basic Information: App ID, A…
   SMOKE_SLACK_CHANNEL=…          # the channel's details, at the bottom: C…
   SMOKE_SLACK_USER_ID=…          # optional: your profile, ⋯, Copy member ID, U…
   ```

   Without the first four, the live channel's test is skipped. The `slackAvailability` case needs only `SMOKE_SLACK_TOKEN` and `SMOKE_SLACK_USER_ID`, and is skipped without them.
4. **The smoke test:**

   ```bash
   pnpm smoke packages/askdare-slack
   ```

   It posts a one-way request and a live one, and signs two events with the real signing secret: a reply, which makes the add-on read the request's metadata back through `conversations.history` and check it was posted by this app, and a ✅. It then sends three messages of a visitor (one with `<!channel>`, one of 4,000 characters, and one full of `<!`, `<@` and `<#`), closes the chat, and reads the thread with `conversations.replies` (the test only; the add-on never calls it) to check each arrived whole and in one post, in a quote with no mention or link in it. Slack's docs don't say how long a quote may be: if the long one fails, Slack refused its quote and the add-on posted the labelled line instead. It also posts a long earlier conversation (`handoff.live.wholeConversation`) to a third request's thread, about 30,000 characters at one post a second, and checks that every message appears once across the request and the thread, that each post is within 4,000 characters, and that no mention was read. Nobody in the channel should get an `@channel` notification. The run leaves three requests and their threads in the channel. The `slackAvailability` case asks Slack whether you are active, with and without `doNotDisturb: 'unavailable'`, and checks that each answer comes within two seconds with no warning. It also asks for a made-up member ID and checks the `user_not_found` warning, which must hold no ID.
5. **An app with the live channel,** in a throwaway worktree of the branch, so nothing of it is committed: `git worktree add ../askdare-slack-live`, then `pnpm install` and `pnpm build` there. In its `examples/starter`:
   - `pnpm add @boldare/askdare-slack@workspace:*`;
   - in `askdare.config.ts`, give the bot `handoff: { live: { names: true }, content: 'summary' }`;
   - in `app/api/chat/[...path]/route.ts`, pass `liveChannel: slackLiveChannel({ token: process.env.SLACK_BOT_TOKEN ?? '', signingSecret: process.env.SLACK_SIGNING_SECRET ?? '', channel: process.env.SLACK_HANDOFF_CHANNEL ?? '', names: true })` to `createChatHandler`;
   - in its `.env.local`, `OPENAI_API_KEY`, `ASKDARE_MODEL` and `CHAT_SECRET` as usual, and `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` and `SLACK_HANDOFF_CHANNEL` with the values above;
   - `pnpm dev`, on port 3000.
6. **A public URL for Slack.** Run a tunnel of your choice to port 3000, such as `ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`, installed your usual way. In the app's settings, **Event Subscriptions**: turn them on, set the Request URL to `https://<tunnel host>/api/chat/handoff/slack` (it must show **Verified**), subscribe to the bot events `message.channels` and `reaction_added`, and save. Slack may ask to reinstall the app.
7. **The round trip.** Go through it once in the chat, as a visitor who presses **Talk to a person**. To see the raw answers, drive the visitor's side with `curl` (the bot is the starter's `support`):

   ```bash
   B=http://localhost:3000/api/chat; J=(-H 'content-type: application/json' -H 'origin: http://localhost:3000')
   T=$(curl -s "${J[@]}" -d '{"botId":"support"}' $B/session | jq -r .accessToken)
   R=$(curl -sN "${J[@]}" -H "authorization: Bearer $T" -d '{"botId":"support","text":"Hi"}' $B/messages | grep -o '"resumeToken":"[^"]*"' | head -1 | cut -d'"' -f4)
   live() { curl -s "${J[@]}" -H "authorization: Bearer $T" -d "{\"botId\":\"support\",\"resumeToken\":\"$R\"$1}" $B/$2; echo; }
   live '' handoff                                   # {"state":"waiting"}: the request is in the channel
   live ',"text":"<!channel> hello & <b>bye</b>"' live # in the thread, as typed: no @channel, no bold
   live '' live                                      # read the person's replies
   ```

   Check, and record each in the pull request:
   - the request in the channel, with the instructions in its thread, and no conversation ID in it;
   - the visitor's text in the thread as typed, in a quote under **Visitor**, with no `@channel` notification, and your own notification of the thread starting with "Visitor:"; send one with line breaks and "The chat has ended" too: every line has the quote's bar, unlike the add-on's own sentences;
   - a reply in the thread, with a link added through Slack's link button and an `@mention`: `live '' live` returns it within seconds as `author: "person"`, with your full name (or, without one, your display name), the link as `[label](url)` and the mention as plain text;
   - a file uploaded in the thread: the thread answers that files don't reach the visitor, and `live '' live` shows nothing new; an edited reply changes nothing;
   - restart `pnpm dev` and reply again: the first reply after a cold start still arrives (one `conversations.history` read within Slack's three seconds; Slack's **Event Subscriptions** page lists no failed deliveries);
   - ✅ on the request: `live '' live` answers `"state":"ended"`, and the thread says the chat has ended; one more reply in the thread gets the sentence that the visitor's conversation is gone;
   - a new chat left alone for the bot's `waitMinutes` (set it to 1 to wait less): the next `live '' live` answers `"missed"`, and the thread says nobody joined in time.

   Then check the whole conversation. Give the bot `handoff: { live: { names: true, wholeConversation: true }, content: 'transcript' }`, and keep the route's `maxDuration` at 300. Start a new conversation longer than one history page (about 100 stored items): about 60 turns through the `T` and `R` lines and `live ',"text":"…"' messages`, one of them with `<!channel>` early on. Then `live '' handoff`, and record in the pull request:
   - the request in the channel, with the newest messages
   - in its thread, after the instructions, posts about a second apart, each starting with "Earlier in this conversation (n of m):"
   - every earlier message once, oldest first, from "Hi" up to the message just before the request's first one, with nothing posted twice
   - the old `<!channel>` as text, with no notification
   - a ✅ on one of those posts ends the chat.

   Then check `slackAvailability` on the same bot, which has no form. In `askdare.config.ts`, add `available: slackAvailability({ token: process.env.SLACK_BOT_TOKEN ?? '', people: ['<your member ID>'], cacheSeconds: 10, doNotDisturb: 'unavailable' })` to its `handoff`, with `slackAvailability` imported from `@boldare/askdare-slack`. Start a new conversation for each line (the `T` and `R` lines above), then `live '' handoff`, and record each in the pull request:
   - while you are active in Slack: `{"state":"waiting"}`.
   - **Set yourself as away** in Slack's menu under your picture, wait 10 seconds: `{"state":"unavailable"}`, and nothing new in the channel.
   - back to active, with a notification schedule (**Preferences**, **Notifications**) that covers now: `{"state":"unavailable"}`.
   - with no schedule that covers now, pause notifications by hand: record what happened. Slack doesn't show an app such a pause, so `waiting` is expected.
   - quit Slack on the computer and keep only the phone app open: record whether you stayed active.
8. **Clean up:** stop the tunnel, remove the worktree, and in the app's settings remove the Request URL or delete the app.

## 4. Afterwards

- Revoke or rotate the key when you no longer need it, and the OpenRouter, Anthropic, S3, R2 and HubSpot keys too.
- Delete the Zendesk test client (Admin Center, Apps and integrations, APIs, OAuth clients).
- Delete the Slack test app (api.slack.com/apps, Basic Information, Delete App), which revokes its token.
- Check the project's usage page. A full S1 run uses a few tens of thousands of tokens.
