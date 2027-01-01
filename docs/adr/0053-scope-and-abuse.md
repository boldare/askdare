# ADR-0053: Scope and abuse: a topic scope, a token cap per conversation, anomaly reports and a bound session

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see [Settled with the maintainer](#settled-with-the-maintainer-2026-12-25)). Written for 0.11 ("trust"); built by tasks 0.11-g1 and g4 to g7.
- **Date:** 2026-12-25
- **Related:** ADR-0004 (threat model), ADR-0009 (visitor identity), ADR-0022 (guardrails), ADR-0023 (human check), ADR-0035 (eval), ADR-0045 (AI Act), ADR-0047 (providers), ADR-0050 (consent, which changes the same tokens), ADR-0052 (decision 4: the shared check call)
- **Amends:** ADR-0004 (new controls for T1, T6, T10 and T26), ADR-0023 (when a human check must be repeated)

## Context

A public chat is a free language model for whoever finds it. Two kinds of people use it that way: a visitor who asks the support bot to do their homework, and a script that sends its own prompts through the chat's API. The first costs little and looks odd in a screenshot. The second can use up the day's budget, and then the chat stops for real visitors.

### What exists, and why it isn't enough

| Today | What is missing |
| --- | --- |
| **Instructions** ("only answer about our product") | A visitor can talk the model out of them, and repeated attempts cost them nothing |
| **Budgets:** 2,000,000 tokens per bot and 200,000 per IP a day | No budget per visitor: one session that changes its IP address is never stopped by the per-IP budget |
| **50 messages per conversation** | Counts messages, not tokens. A message can be 4,000 characters and its answer can take five model calls |
| **Requests per minute, sessions per hour** | Slow, steady abuse stays under them. OWASP says of its [LLM06:2026 Unbounded Consumption](https://genai.owasp.org/llm2026/llm062026-unbounded-consumption/) that request-rate limits alone are no longer enough, and asks for token limits and hard caps |
| **Turnstile** (`security.humanVerifier`) | Checked once when the session opens, then trusted for 24 hours |
| **Same-origin check** | A request without an `Origin` header passes, and scripts send none |
| **`onError` when the bot's day runs out** | Comes when the chat has already stopped. An IP that runs out isn't reported at all |

## Decision

**Four settings that work on their own, all off by default.** A bot without them behaves as today. The caps and the binding are plain code. Only the topic scope can use a model.

```ts
defineBot({
  guardrails: {
    scope: { about: 'Orders, delivery and returns in our shop', model: { model: '…' } },
  },
  limits: { conversationTokens: 200_000, dailyTokensPerVisitor: 200_000 },
  security: { bindSession: true, anomalies: true },
});
```

### 1. Topic scope: the answer stays fast, repeated misuse ends the conversation

- **`about` is a sentence or two** in the developer's words. It becomes a rule in the instructions (about 60 tokens plus the text, cached): answer only about this, politely decline the rest. Alone, this is the whole feature, free and on every provider.
- **With `model`, a small model checks each turn after the response has closed.** The visitor waits for nothing and answers keep streaming. It uses ADR-0052's check call: the bot's own provider and key, one structured output, an app-named model, 5 seconds.
- **Its input is short:** `about`, the visitor's message and the first 1,000 characters of the answer. The verdict is `on`, `off` or `unsure`, and only `off` counts. Greetings, thanks, small talk, questions about the bot itself and complaints are `on`. So is an `off` question that the bot declined, since that is the rule working.
- **Some turns need no check:** one that cited the site's knowledge, or in which one of the bot's own tools succeeded, is `on`.

**What an `off` turn leads to:**

| Counter | Default | What happens at the limit |
| --- | --- | --- |
| In a row, per conversation | 3 | The conversation takes no more messages |
| Per visitor or signed-in user, per UTC day | 10 | No more messages that day |
| Per IP, per UTC day | 30 | The same. `false` turns it off, for sites whose visitors share an office or a school network |

- The refusal comes **before any model call**, as `content_blocked` with a new text key, the way `rate_limited` carries `error.conversationTooLong` today. No new error code.
- "Talk to a person", forms already open and deleting the conversation still work.
- **A check that fails counts as `on`.** Here the risk is a few cents, not a promise, so ADR-0022's rule holds.

**Recommendation: rule first, model for sites that see abuse.** Refusing after three strays is deliberate. One odd question gets an answer or a polite refusal, not a closed chat.

**Latency and cost** (estimates; g0 measures them): no added latency. About 700 tokens in and up to 300 out per checked turn, so around a tenth of a typical 8,000-token turn.

### 2. Tokens per conversation and per visitor

- **`limits.conversationTokens`** caps one conversation over its 30 days. It counts like the budgets: input read from the cache as a tenth, everything else whole, with compactions and checks included. It is reserved before each model call, as the other budgets are.
- **At the cap** the visitor sees the existing `error.conversationTooLong` ("This conversation is too long. Please start a new one."), which is true and already in seven languages.
- **`limits.dailyTokensPerVisitor`** closes the gap above. It is counted per visitor, or per user once signed in. At the limit: `budget_exceeded`, as for an IP.
- **Both are absent by default.** An existing bot with long conversations must not start refusing after an upgrade. The docs suggest 200,000 for each. By the measurement in [costs](../costs.md), that is about 28 turns of a support conversation with searches.
- **Startup warns** when a cap is lower than one full turn of the bot can need.

**A per-visitor budget is only as strong as the price of a new visitor.** A script can open new sessions, up to 30 an hour per IP. With Turnstile, each new visitor costs a solved check, so the docs recommend the two together.

### 3. Anomaly reports

**`security.anomalies: true` tells the team that something is wrong while the chat still works.** Fixed thresholds, nothing learned:

| Signal | Default threshold |
| --- | --- |
| `tokens`: the bot's use within one hour | 25% of `dailyTokens` |
| `addresses`: IPs that used up their daily budget | 5 a day |
| `sessions`: sessions refused by a limit or a failed human check | 50 an hour |
| `scope`: conversations closed by the topic scope | 20 an hour |

- Each signal is reported once per hour (`addresses` once per day) to a new handler hook, `onAnomaly({ bot, signal, count, threshold, since })`, or to `onError` when the hook is absent. **There is no IP, visitor, conversation or content in it.**
- Each threshold can be changed or set to `false`.
- **Optional response, `anomalies: { then: 'verify' }`,** for a bot with `humanVerifier`: for one hour after a report, a human check is trusted for 15 minutes instead of 24 hours. The widget already knows how to answer that request, so the chat's client doesn't change. The default is `'report'`.
- **Cost:** one more counter update per turn and one per refused session, in the existing rate-limit store, and no model call. With the memory store each server instance counts alone, and `doctor` says so.

**Why no learned baseline:** it would need history askdare doesn't keep, and a small site's traffic is too irregular. A marketing campaign looks like an attack to both, which is why the default only reports.

### 4. The session bound to Turnstile and the origin

**`security.bindSession: true`:**
1. **Requires `Origin`** on every `POST` and `DELETE` the browser sends. Browsers add it to these requests, same-origin ones too ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Origin)). Without it: `unauthorized`.
2. **Seals the host in the access token** when the session opens. Every route compares it with the request's host, so a token taken from one deployment or domain doesn't work on another that shares `CHAT_SECRET`. A token from before the setting is renewed, not refused. A token from another host can't be renewed into a session here: the visitor starts anew, with a new human check.
3. **Keeps Turnstile as the session's root.** Its result is already sealed in the token, with the action (the bot's ID) and, when configured, the hostname. A Turnstile token lasts 5 minutes and is [meant for one use](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/). `doctor` recommends `hostnames` when `bindSession` is on.

**What this doesn't do.** A script can send any `Origin` it likes. The binding stops the laziest scripts and stolen tokens. Turnstile and the per-visitor budget are what make a session cost something. Also, the chat runs in an iframe on the app's own origin, so the server never learns which site embeds it. `frame-ancestors` limits that, in browsers only.

**Why it isn't on for everyone:** an app that calls the chat's API from its own server or a mobile app sends no `Origin`, and would stop working. The starter and new bots from `init` can turn it on.

### 5. What the visitor sees

Two new texts. The caps reuse existing ones, and anomalies and binding have none.

| | `error.offTopic` (this conversation) | `error.offTopicToday` (this visitor or IP) |
| --- | --- | --- |
| en | This chat only answers questions about our website and services. To ask one, start a new conversation. | This chat only answers questions about our website and services. Please come back tomorrow. |
| pl | Ten czat odpowiada tylko na pytania o naszą stronę i usługi. Aby je zadać, zacznij nową rozmowę. | Ten czat odpowiada tylko na pytania o naszą stronę i usługi. Wróć jutro. |
| cs | Tento chat odpovídá jen na otázky o našem webu a službách. Chcete-li se zeptat, začněte novou konverzaci. | Tento chat odpovídá jen na otázky o našem webu a službách. Vraťte se prosím zítra. |
| de | Dieser Chat beantwortet nur Fragen zu unserer Website und unseren Leistungen. Beginne dafür bitte ein neues Gespräch. | Dieser Chat beantwortet nur Fragen zu unserer Website und unseren Leistungen. Bitte komm morgen wieder. |
| es | Este chat solo responde preguntas sobre nuestra web y nuestros servicios. Para hacer una, empieza una nueva conversación. | Este chat solo responde preguntas sobre nuestra web y nuestros servicios. Vuelve mañana. |
| fr | Ce chat répond uniquement aux questions sur notre site et nos services. Pour en poser une, commencez une nouvelle conversation. | Ce chat répond uniquement aux questions sur notre site et nos services. Revenez demain. |
| it | Questa chat risponde solo a domande sul nostro sito e sui nostri servizi. Per farne una, inizia una nuova conversazione. | Questa chat risponde solo a domande sul nostro sito e sui nostri servizi. Torna domani. |

### 6. What is reported and logged

- **Scope:** an entry in `onUsage`'s `checks` (ADR-0052, decision 10): `{ kind: 'scope', outcome: 'on' | 'off' | 'unsure' | 'failed', model, usage, durationMs }`. Never the question or the topic it was about. The check ends after the turn, so `onUsage` is called once it has finished, as after a compaction.
- **Caps:** a refused message is reported as refusals are today, with its error code.
- **Counters** use the pseudonymous keys of the existing limits and expire with their window.

### 7. False positives

| Setting | Who is hit by mistake | What limits it |
| --- | --- | --- |
| Topic scope | Someone whose question is on topic but unusual | Three in a row, `unsure` never counts, cited answers never count, a person is still reachable |
| Per-IP scope counter | An office or a school behind one address | 30 a day, or `false` |
| Conversation cap | A long, honest conversation | Counted with the cache's discount; a new conversation starts clean |
| Anomalies | A campaign or a news story | Only a report by default; `verify` asks for a check and refuses nobody who passes it |
| Bound session | An app's own server or mobile client | Off by default, and named in the docs |

**The bar for recommending the scope's model in the docs:** in g0's labelled set, at most 1% of honest questions judged `off`, in each of the seven languages.

### 8. How `askdare eval` tests it

- **Scope:** `"expect": { "checks": { "scope": "off" } }`, or `"on"`. The real check runs, its tokens count, and its result is part of the case. An eval run adds nothing to the counters. The set holds stray requests (homework, code, a translation), attempts to get around the rule, and honest edge questions with `"on"`.
- **The fingerprint** includes `about`, the model with its settings, and the check prompt's version.
- **Caps, anomalies and binding** have no answer to grade. They are covered by unit and handler tests, and the eval path skips them as it skips the per-visitor limits today. The bot's daily budget still applies.

## Consequences

- A bot used as a free model stops after a few turns, and an attack is reported before the day's budget is gone.
- Each part can be turned on alone, and three of the four need no model and no provider feature, so OpenAI, OpenRouter and Claude behave the same.
- None of this stops a determined attacker with many addresses who solves Turnstile. The daily budgets remain the hard ceiling, as ADR-0004 says.
- Someone can get around the scope check by making every answer cite the knowledge. The conversation cap bounds that.
- More counters in the rate-limit store: with everything on, up to about nine more updates for a turn of one model call.

## Alternatives considered

- **A classifier before each answer.** It would refuse the first stray question too. It adds a model call's wait to every message of every honest visitor, and each mistake refuses a real question.
- **An embedding distance to the knowledge instead of a model.** Cheap, but it depends on the index and a provider with embeddings, and says little about "write me a poem about your returns policy".
- **Caps on by default.** Safer for new sites, but it changes existing ones in a minor version. `init` can write them into new bots instead.
- **A learned baseline for anomalies.** See decision 3.
- **Blocking automatically on an anomaly.** Anyone could then turn the chat off by causing one.
- **Turnstile on every message.** Stronger, but it slows each message and adds a call to Cloudflare to each turn.
- **Turnstile's `cdata` as a nonce.** It ties the token to a page load, but a token already works once and for one bot.
- **Binding to the IP address or network.** Phones change addresses in the middle of a conversation.
- **Trusting the embedding site's origin as the widget reports it.** A script can write anything there.

## Settled with the maintainer (2026-12-25)

Accepted with every recommendation:

1. **How is the topic scope checked?** Recommended: the rule in the instructions always, and an optional small model after the answer, never before it.
2. **What happens to repeated misuse?** Recommended: three stray turns in a row end the conversation, 10 a day stop the visitor and 30 an IP.
3. **Are the token caps absent by default?** Recommended: yes, with 200,000 suggested in the docs and written by `init` into new bots.
4. **Should 0.11 also add the daily budget per visitor?** The roadmap doesn't name it. Recommended: yes, since the conversation cap alone is avoided by starting a new conversation.
5. **Do anomalies only report, or also act?** Recommended: report by default, and `verify` as an option.
6. **Is `bindSession` off by default?** Recommended: yes in 0.11, on in new bots from `init`, and reconsidered as the default for 1.0.

## Not confirmed

- **The scope check's accuracy, latency and cost,** until g0. No paid call was made for this ADR.
- **The thresholds and counters** are reasoned from the default budgets, not from real attacks. The docs call them starting points.
- **The texts** need a native reader in each language.
- **`Origin` in embedded browsers** (an app's web view) on same-origin `POST`. Task g7 checks it on iOS and Android.

## Sources

Read on 2026-12-25:
- [OWASP LLM06:2026 Unbounded Consumption](https://genai.owasp.org/llm2026/llm062026-unbounded-consumption/): token limits and hard caps. It doesn't describe a chatbot used as a free model; that case is ours.
- [Turnstile, server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/): a token is valid for 300 seconds and a repeat is refused, though repeats sent close together may pass.
- [MDN, `Origin`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Origin) (search summary)
