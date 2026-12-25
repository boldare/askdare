# Going public: deployment checklist

Complete every step before the chat is reachable from the internet, demos included. The reasoning is in [THREAT_MODEL.md](../THREAT_MODEL.md).

## 1. OpenAI project

1. Create a **dedicated project** for this deployment in the OpenAI dashboard. Don't reuse a project that other apps use.
2. Create a **restricted API key** with only the permissions askdare needs: Responses API (write), conversations (write) and List models (read); add Vector Stores (read) for a knowledge base, Files (write) for attachments and Model capabilities (request) for voice input. `npx @boldare/askdare doctor` tells you which one is missing.
3. Set an **allowlist of models** to the one your bot uses.
4. Set a **monthly budget with "Enforce a hard limit"** and email alerts at 50% and 80%. Send a test alert.

## 2. Secrets and environment

```bash
openssl rand -base64 32   # use the output as CHAT_SECRET
```

| Variable | Required | Notes |
|---|---|---|
| `OPENAI_API_KEY` | yes | The restricted key from step 1 |
| `CHAT_SECRET` | yes | At least 32 random characters. Never commit it. |
| `CHAT_SECRET_PREVIOUS` | during rotation | Comma-separated former secrets |
| `IDENTITY_SECRET` | for signed-in visitors | Shared with your site's backend only; never in a page or in git |
| `TURNSTILE_SECRET_KEY` | for a human check | The Turnstile widget's secret key; see step 3 |
| `ASKDARE_DISABLED` | no | Set `true` to switch every bot off. It takes effect when the app restarts with the new value: on Vercel, redeploy; on Heroku, changing a config var restarts the dynos. |

### Rotating the chat secret

With `CHAT_SECRET_PREVIOUS`, visitors keep their conversations and files through a rotation. Pseudonyms still change from the deploy on, the console signs everyone out once, and `doctor` and `eval` need the new secret before the old one is removed ([what changes](privacy.md#rotating-secrets)). To rotate:

1. Generate a new secret. Move the current one to `CHAT_SECRET_PREVIOUS` (after a comma, if a former one is still there) and set the new one as `CHAT_SECRET`, in every environment that serves this app's traffic.
2. Deploy, or restart, so that every instance runs with both.
3. Right after the deploy, put the new secret where `askdare doctor` and `askdare eval` read it: your CI's secret store and the env file you pass with `--env-file`. Run `doctor` against the app to check.
4. Write the date down next to your dashboard figures and your own analytics: from that day, visitors have new pseudonyms, so per-visitor counts start over and prompt experiments split again.
5. Sign in to the console again.
6. After 30 days, when the last resume tokens expire, remove the old secret from `CHAT_SECRET_PREVIOUS` and deploy again.

If the old secret may have leaked, skip `CHAT_SECRET_PREVIOUS`: everything sealed with the old secret stops working at once, and visitors start new conversations.

## 3. Bot configuration

- **`security.allowedOrigins`:** the exact sites allowed to embed the widget, such as `https://www.example.com`. No paths and no wildcards. The app's own origin is always allowed.
- **Where conversations live:** For production, we recommend keeping conversations in your own store, such as Postgres with `@boldare/askdare-postgres`, so that the model provider keeps none of them. See [Own your data](own-your-data.md). The default, OpenAI Conversations, needs no database and is fine for a prototype or a small site.
- **`limits`:** start with the defaults and tune `dailyTokens` (per bot) and `dailyTokensPerIp` to your budget. Add `limits: { globalDailyTokens }` to `createChatHandler` to cap all bots together. These budgets are the main cost control; the OpenAI hard limit is the backstop.
- **Instructions:** they must contain **no secrets**. Assume visitors can make the model reveal them.
- **Guardrails:** decide whether the bot needs OpenAI moderation (`moderation`), your own rules for messages and answers (`onInput`, `onOutput`), or untrusted tool results (`toolResults: 'untrusted'`) for tools that return third-party text. All are off by default. See [Guardrails](guardrails.md).
- **Human check (optional):** limits bound what one address can spend, not what many addresses can. For a public chat that attracts scripted abuse, add `security.humanVerifier: turnstile({ siteKey })` and set `TURNSTILE_SECRET_KEY`. Visitors then pass Cloudflare Turnstile when a session starts ([Configuration](configuration.md#human-check)). Create the widget in the Cloudflare dashboard with your app's host name, not the sites that embed the chat: the challenge runs in the chat's iframe, on your app's origin. Name Cloudflare in your privacy notice.

## 4. Rate limits across instances

The default counters live in memory and work per instance. If more than one instance serves traffic (Vercel, several Heroku dynos, autoscaling), use a shared store:

```ts
import { upstashStore } from '@boldare/askdare-upstash';

export const { GET, POST, DELETE } = createChatHandler({
  bots,
  limits: { store: upstashStore() }, // UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
});
```

To make sure a production deployment never runs with per-instance counters, add `requireSharedStore`. The route then refuses to load without a shared store, instead of logging a warning:

```ts
limits: { store: upstashStore(), requireSharedStore: process.env.NODE_ENV === 'production' },
```

**Client IP:**
- The client IP comes from proxy headers. The default `trustProxy: 'auto'` detects Vercel and assumes one proxy otherwise, which matches Heroku.
- Behind additional proxies (a CDN in front of Heroku, for example), set `trustProxy` to the number of proxies.
- **Never expose `next start` directly to the internet.** Without a proxy that sets `X-Forwarded-For`, clients choose their own IP and per-IP limits stop working.

## 5. Hosting

- **Vercel:** keep `export const maxDuration = 300` in the route file, and keep each bot's `limits.turnTimeoutMs` below it.
- **Heroku:**
  - Use `web: next start --port $PORT --keepAliveTimeout 95000` in the `Procfile`.
  - Streaming already sends a first byte immediately and heartbeats every 15 s, which satisfies Heroku's 30 s and 55 s router rules.
- **Behind nginx or another proxy:** don't buffer `text/event-stream` responses. askdare sends `X-Accel-Buffering: no`.

## 6. Privacy and transparency

- **Retention:**
  - With the default store, OpenAI keeps conversations with no expiry (ADR-0003), nothing can list or sweep them, and deleting one [doesn't erase its messages](privacy.md#what-deleting-does-at-openai). If you must honour erasure requests, use your own store.
  - Decide on and document a retention policy.
  - With your own store, sweep old conversations on a schedule ([Own your data](own-your-data.md#8-sweep-old-conversations)).
- **Disclosures:**
  - Publish a privacy notice that names OpenAI (and Upstash and your database host, if used) as processors.
  - Tell visitors they are talking to an AI (EU AI Act, art. 50). The chat says so under the message field by default; add `widget.disclosure.privacyUrl` to link your privacy notice ([Styling](styling.md#1-configuration)). In your own markup, or your own page in the widget's iframe, place the `Disclosure` primitive ([React](react.md#your-own-markup)). `askdare doctor` lists bots with `disclosure: false`, so you can confirm each one is deliberate.
- **Compliance:** [Compliance](compliance.md) goes through the AI Act's disclosure duty, the GDPR (the DPA with OpenAI, retention and deletion), data residency, the resume token in a chat inside your page, accessibility and hosts other than Vercel and Heroku.

## 7. Final check

- [ ] Restricted key, model allowlist and a hard spend limit, with a tested alert.
- [ ] `CHAT_SECRET` is random, at least 32 characters, and not in git.
- [ ] `allowedOrigins` lists only your sites.
- [ ] You chose where conversations live: your own store (recommended), or the default for a prototype or a small site.
- [ ] Shared store configured if you run more than one instance, and `requireSharedStore` on if that must never be forgotten.
- [ ] If the chat is public and anonymous, you decided whether it needs a human check, and tested it with Cloudflare's test keys.
- [ ] Instructions contain no secrets.
- [ ] Guardrails decided: moderation, `onInput`/`onOutput` and `toolResults` ([Guardrails](guardrails.md)).
- [ ] Privacy notice, retention decision and AI disclosure are in place, checked against [Compliance](compliance.md).
- [ ] If visitors rate answers, your notice covers their comments, and `onFeedback` keeps them no longer than you need.
- [ ] You know how to flip `ASKDARE_DISABLED=true` and redeploy or restart, and how long that takes on your host.
- [ ] `npx @boldare/askdare doctor --url <your app> --env-file <production env>` reports no problems ([Deployment](deployment.md)).
