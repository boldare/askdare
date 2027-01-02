# Compliance

This page lists what the law asks of a chatbot on a public website, what askdare does about each point, and which decisions stay with you. It names the laws and cites them, but **it isn't legal advice**. Whether a rule applies to you, and whether askdare's defaults are enough, depends on your role, your site and your users. Check with your legal advisers.

Legal texts and OpenAI's terms were checked on 2026-11-21 against the sources at the [end of this page](#sources), and those behind [Marking of generated content](#marking-of-generated-content) on 2026-12-19. Both change: check the sources again before you rely on a date or a limit.

## At a glance

| Topic | What askdare does | What you decide |
| --- | --- | --- |
| [Telling visitors they talk to an AI](#1-telling-visitors-they-talk-to-an-ai) (AI Act, art. 50(1)) | A note under the message field, on by default | Keep it, word it, or turn it off when your page already says so |
| [Marking generated content](#marking-of-generated-content) (AI Act, art. 50(2)) | Marks each answer the model wrote for software, and tells the bot to say it is an AI when asked, both on by default | Turn on your model provider's text watermark, off by default at OpenAI |
| [Personal data](#2-personal-data-gdpr) (GDPR) | By default, stores nothing on your server but rate-limit counters; sends a pseudonym, not an identity, to OpenAI; lets visitors delete their conversation, though [OpenAI keeps its messages](privacy.md#what-deleting-does-at-openai); with [your own store](own-your-data.md), deletes erase them and a sweep removes old conversations | Your privacy notice, the DPA with OpenAI, a retention policy for conversations |
| [Data residency](#3-data-residency) | Uses OpenAI's global endpoint, or a regional one set in `OPENAI_BASE_URL`; can keep conversations and knowledge in your own database | Where your database runs, and whether OpenAI's processing of requests is acceptable |
| [The conversation handle in the browser](#4-the-conversation-handle-in-the-browser) | Keeps it in the widget's iframe | Whether to show the chat inside your own pages |
| [Accessibility](#5-accessibility) (European Accessibility Act) | Targets WCAG 2.2 AA | Your site's own conformance |
| [Moderation and guardrails](#6-moderation-and-guardrails) | Opt-in OpenAI moderation, hooks to block or redact messages and answers, untrusted tool results | Which of them your bot needs, and what blocked visitors see |
| [Bot protection](#7-bot-protection) | Rate limits and daily budgets by default; an optional human check with Cloudflare Turnstile | Whether your chat needs the human check, and naming Cloudflare in your privacy notice if it does |
| [Hosting](#8-hosting-outside-vercel-and-heroku) | Supports the Node.js runtime only | Where it runs, and that host's logs |

## 1. Telling visitors they talk to an AI

**The rule.** Under Article 50(1) of the AI Act, AI systems that interact directly with people must be designed so that those people are informed they are interacting with an AI system, unless that is obvious to a reasonably well-informed person in the context. Article 50(5) says the information must be clear and distinguishable, given at the latest at the first interaction, and accessible. Article 50 applies from 2 August 2026 (Article 113). The Digital Omnibus on AI, Regulation (EU) 2026/1744, moved the high-risk rules to 2 December 2027 and 2 August 2028; it didn't change Article 50(1) or its date.

The duty in Article 50(1) is the provider's: whoever develops the system, or has it developed, and puts it into service under its own name. When you put a bot on your site with your instructions, your legal advisers will tell you whether that is you.

**What askdare does.** By default, the chat shows "You’re chatting with an AI assistant. It can make mistakes." under the message field, before the visitor writes anything.

```ts
defineBot({
  // …
  widget: {
    disclosure: { privacyUrl: '/privacy' }, // adds a "Privacy policy" link
  },
});
```

- You can change the wording with `widget.texts` (`disclosure.text`, `disclosure.privacy`). See [Styling](styling.md#1-configuration) and [Texts](texts.md).
- `disclosure: false` hides it. Do that only when your page already tells visitors they are talking to an AI.
- **The greeting next to the launcher** (`widget.launcherGreeting`, off by default) is often the first thing visitors read from the assistant. Its default text says it is an AI assistant; if you write your own with `texts['launcher.greeting']`, say so too ([Embedding](embedding.md#a-greeting-and-an-unread-badge)).
- **If you build your own markup** with the primitives of `@boldare/askdare/react` ([React](react.md#your-own-markup)), or show your own page in the widget's iframe ([Embedding](embedding.md#your-own-page-in-the-iframe)), place it with the `Disclosure` primitive, which follows the same `widget.disclosure` setting and texts. In development, `Root` and `EmbedRoot` note once in the console when the chat rendered without a `Disclosure`, and `askdare doctor` lists each bot with `disclosure: false` as information, not a failure. Neither forces the notice on you: `disclosure: false` silences both.
- **With `@boldare/askdare-ai-sdk`** ([AI SDK UI](ai-sdk.md)) **or `@boldare/askdare-ag-ui`** ([AG-UI](ag-ui.md)), the chat's components are your app's, so your app shows the notice: `config.widget.texts['disclosure.text']` before the first message, with `disclosure.privacyUrl` as a link, unless `config.widget.disclosure` is `false`. askdare can't check that it does.

**When a visitor asks.** The Commission's guidelines on Article 50 expect a system to say it is an AI whenever it is asked, and whenever the person seems to be misled about it (point 40). By default askdare adds one rule to every bot's instructions: if the visitor asks whether they are talking to a person, or seems to believe so, the bot says plainly, in their language, that it is an AI assistant, and never claims to be human, even when your instructions give it a name or a persona. After a [live chat](handoff.md#live-chat), it can still say that a person wrote the earlier messages.

- `transparency: { selfDisclosure: false }` in `defineBot` leaves the rule out ([Configuration](configuration.md#transparency)). Do that only when your own instructions cover it.
- It is an instruction to a model, not a guarantee. If your bot has a persona, test it with your model, for example with a graded `rubric` in [`askdare eval`](eval.md).

### Marking of generated content

**The rule.** Article 50(2) asks providers of systems that generate synthetic text, images, audio or video to mark the outputs in a machine-readable format, detectable as artificially generated, as far as technically feasible. It applies from 2 August 2026; systems already on the market before then had until 2 December 2026 (Article 111(4), added by the Digital Omnibus).

**What the code of practice expects for chat text.** The [Code of Practice on Transparency of AI-Generated Content](https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content), which is voluntary, treats the text shown in a chat as free-form text, which can't carry metadata. For it, the code asks for one layer: an imperceptible **watermark** in the words themselves, and none under 200 tokens, which is most chat answers. Only the model that writes the text can add a watermark. The code and the guidelines let you rely on your model provider's one, and you stay responsible for showing that your setup complies.

**1. Turn on your model provider's watermark (recommended).** In OpenAI's API, text watermarking is **off by default**. Turn it on in the organization's or project's settings ("Allow text watermarking"), for the models your bots use. askdare can't do it for you: it isn't a request parameter, and an ordinary API key can't read the setting, so `askdare doctor` **doesn't check it**. OpenAI reports about 80% detection at 200 tokens and 95% at 400, and opens its detector only to approved researchers and expert organizations. With another provider, ask whether its models watermark text at all.

**2. Know what weakens it.** askdare streams the model's text as the model wrote it. These change the words or characters, and any of them can weaken a watermark:

- repeated citation markers are merged into one;
- your `onOutput` hook redacts an answer ([Guardrails](guardrails.md#your-own-rules-oninput-and-onoutput)), which replaces the text the visitor sees;
- a visitor who copies an answer gets the rendered text, without its Markdown;
- anything done to the text later: a translation, an edit, a summary. In one of OpenAI's tests, replacing a quarter of the words with synonyms dropped detection to about 17%.

**3. askdare's own marks (on by default).** Each answer the model wrote is also marked for software while it is in the chat:

| Where | The mark |
| --- | --- |
| The [protocol](protocol.md#answers-generated-by-ai) | `ai: true` on `message.end`, and on answers in the history |
| The page | `ai-disclosure="ai-autonomous"` on the answer's element ([`Message`](react.md#your-own-markup)), and `message.ai` in `useChat` |
| The adapters | `metadata.askdare.ai` ([AI SDK UI](ai-sdk.md#data-parts-and-metadata)), `RUN_FINISHED.result.ai` ([AG-UI](ag-ui.md#run_finishedresult)) |
| Your records | `ai` and `model` in [`onTranscript`](route-handler.md#ontranscript) |

The attribute's name and value come from a [W3C Community Group report](https://w3c-cg.github.io/ai-content-disclosure/), which isn't a W3C standard. It changes nothing a visitor sees: the visible notice stays the note above.

An answer that `onOutput` redacted **keeps the mark**, since what is left is still the model's. askdare can't tell a small redaction from a whole text of your own, so that text is marked too: to refuse an answer in your own words, return `block` with a `message` instead. A message a person wrote in a live chat has no mark, nor has a fixed text such as the greeting or an error. `transparency: { marking: false }` turns the marks off for a bot; the `ai` in your own records still states the fact.

**What the marks don't cover.**

- **An answer that broke off.** The mark comes when an answer ends, so the part shown before an error or a timeout has none.
- **Text that leaves the chat:** copied, forwarded, in a screenshot, or sent on by your code. Only a watermark travels with the words.
- **Proof.** The marks aren't digitally signed. Anyone who can change the page can remove or add them.
- **The watermark's place.** They don't replace it, and they don't replace the visible notice of Article 50(1).
- **Short texts beside the answer:** reply options, and the summary the model writes for your team in a [handoff](handoff.md#what-onhandoff-receives).

Whether Article 50(2) covers your chat's answers, who carries it, and whether these layers are enough is a question for your legal advisers.

## 2. Personal data (GDPR)

[Privacy](privacy.md) lists every piece of data the chat handles, where it goes and how long it stays. This section covers the decisions it leaves to you.

If your basis for the chat is consent, a bot can ask for it before the chat, refuse what visitors send until they agree, and record each acceptance ([Consent before the chat](consent.md)). It is off by default, and often the wrong basis: read that page before you turn it on.

### Roles and the DPA

- For the chat on your site, you decide why and how visitors' data is processed, so you are usually the controller. OpenAI processes it on your behalf, as a processor (GDPR, Article 28).
- OpenAI's [Data Processing Addendum](https://openai.com/policies/data-processing-addendum/) covers API customers. For customers in the EEA or Switzerland the contracting party is OpenAI Ireland Ltd. Transfers out of the EEA rely on the EU standard contractual clauses or an adequacy decision (Articles 45 and 46). Make sure it applies to the OpenAI organization whose key the app uses.
- Upstash, if you use `@boldare/askdare-upstash`, and your hosting provider process data too. See [Subprocessors](privacy.md#subprocessors).
- With [OpenRouter](providers.md#where-messages-go) as the model provider, it takes OpenAI's place as a processor and passes messages on to the company that runs the model. You need its agreement, and its routing settings are part of your assessment. OpenAI stays a processor for what `services` and `openaiEmbedder()` send it: dictations, moderated texts, searches of your documents and the documents themselves.
- With [Claude from Anthropic](providers.md#claude-from-anthropic), Anthropic takes OpenAI's place as the processor for those bots. Its [Data Processing Addendum](https://www.anthropic.com/legal/data-processing-addendum) is public and part of its commercial terms, and its [sub-processors](https://trust.anthropic.com/subprocessors) are listed. OpenAI stays a processor for what `services` and `openaiEmbedder()` send it. See [With Anthropic](privacy.md#with-anthropic).

### Retention and deletion

Storage limitation (Article 5(1)(e)) means keeping data no longer than you need it. Here is what lasts how long:

| What | Kept | How it ends |
| --- | --- | --- |
| Conversations (messages, answers, page context, tool calls and results) | In your own store, until deleted. At OpenAI, no expiry | The visitor's "Start a new conversation" deletes the conversation. At OpenAI [its messages stay](privacy.md#what-deleting-does-at-openai), and nothing else deletes it; in [your own store](own-your-data.md#8-sweep-old-conversations), a scheduled sweep does |
| Stored model responses | 30 days by default, according to OpenAI; none with your own store | OpenAI deletes them |
| Abuse-monitoring logs at OpenAI | Up to 30 days, longer where the law requires it | OpenAI deletes them |
| Prompts and answers at Anthropic, for bots on Claude | Per model, as Anthropic's page read on 2026-12-24: not kept by default, and 30 days on "Covered Models" (Fable, Mythos and Opus 5.6) unless the organisation qualifies for them with zero data retention. Content that safety systems flag: up to 2 years, ZDR included | Under Anthropic's terms, per model ([data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)) |
| Uploaded images and PDFs | 30 days | They expire, or are deleted with their conversation |
| Rate-limit counters with IP addresses | Up to 2 days | They expire |
| [Admin store](admin.md) records: usage, ratings with comments, transcripts if on | `admin.retentionDays`, 30 by default | Deleted with their conversation, and by your scheduled `sweep()` |
| Requests for a person and form values | askdare keeps none: they go to your `onHandoff` and `onLead` | Your own retention, wherever those send them |

- **Conversations outlive the browser's handle.** When the handle expires after 30 days, or the visitor clears the browser, the conversation stays in your OpenAI project. askdare keeps no list of conversations, and OpenAI's API can't list them, so askdare has no tool to find or delete one person's conversation later (right to erasure, Article 17). **Deleting it there doesn't erase its messages either** ([what deleting does](privacy.md#what-deleting-does-at-openai)), so a bot that must honour erasure requests needs your own store. Decide how you will answer such a request, and say in your notice how visitors delete a conversation themselves.
- **Zero Data Retention needs your own store.** OpenAI lists the Conversations API, the default store, as not eligible ([ADR-0003](adr/0003-conversation-state.md)).
- **Handoffs and forms send personal data to you, not to askdare.** A form's values and a handoff's contact details reach your `onLead` and `onHandoff` and are gone from askdare; the visitor typed them for that purpose. Whether a form needs a consent box, and its wording, is yours to decide: add a `consent` field where you need one, and it links your `privacyUrl` ([Forms](forms.md#consent)). That field and the bot's [`consent`](consent.md) setting are separate, and neither fills in the other. With the setting and its `record`, the reports carry the visitor's acceptance too. A handoff carries message content only if you set `content: 'summary'` or `'transcript'` ([Handoff](handoff.md#what-onhandoff-receives)).
- **With your own store** (`@boldare/askdare-postgres`), conversations sit in your database: you set their retention, and a scheduled sweep deletes old ones. The store keeps a random visitor ID or a keyed hash of the user as the owner, so to find a signed-in user's conversations later, record `identity` and `conversationId` from [`onTranscript`](route-handler.md#ontranscript). Turns run with `store: false`, so a ZDR project can use askdare. [Own your data](own-your-data.md) walks through it.

### `safety_identifier`

Every model request carries a `safety_identifier`, which OpenAI uses to trace abuse to one end user instead of your whole project. It is an HMAC of the random visitor ID, or of your user ID for a [signed-in visitor](identity.md), keyed with a secret derived from `CHAT_SECRET`. It holds no name, email or IP address. It is still a pseudonym, not anonymous data: with the secret, it can be linked back. A bot on Claude sends Anthropic the same value as `metadata.user_id`. See [Privacy](privacy.md#safety_identifier).

### Your privacy notice

Visitors must be told who processes their data, for what, and for how long (Article 13). Work through [the checklist in Privacy](privacy.md#for-your-privacy-notice), and link the notice from the AI note with `widget.disclosure.privacyUrl`.

### Storage in the visitor's browser

The chat writes one `localStorage` entry after the visitor's first message, and a second one when they rate an answer. With a greeting next to the launcher, the script on your site writes one `sessionStorage` flag when the visitor dismisses it or opens the chat. It sets no cookies. Whether these need consent under Article 5(3) of the ePrivacy Directive, which exempts storage strictly necessary for a service the user asked for, is your call: [Consent banners](privacy.md#consent-banners) lists the facts that matter.

## 3. Data residency

OpenAI offers [data residency](https://developers.openai.com/api/docs/guides/data-residency) per project, in several regions, Europe (EEA and Switzerland) among them:

- It is available to eligible organizations after contacting OpenAI's sales team. A project's region is chosen when the project is created and can't be changed later.
- Requests go to a regional domain, such as `eu.api.openai.com`.
- Models released on or after 5 March 2026 cost 10% more on data residency endpoints.
- It covers Customer Content at rest for the endpoints OpenAI lists, and processing where the region supports it. System data, such as account and usage data, may still be stored and processed elsewhere.

**What that means for askdare.** By default, askdare stores conversations with OpenAI's Conversations API (`/v1/conversations`), and OpenAI's list of endpoints eligible for data residency doesn't include it. A residency project therefore doesn't keep askdare's conversations in your region. askdare sends its requests to OpenAI's global endpoint unless `OPENAI_BASE_URL` names a regional one. [Regional OpenAI endpoints](deployment.md#regional-openai-endpoints) shows how, and what the EU endpoint covers. It hasn't yet run against a live EU project. [Keeping chat data in the EU](recipe-eu.md) puts the parts together, with what each model route covers and what was tested.

If you need conversations stored in a given region, keep them in your own database, in that region, with `@boldare/askdare-postgres`, and the knowledge base with them. OpenAI then keeps no conversation and no response; it still receives the model requests, embeddings, dictations and moderation checks, and stores attached files until they expire. See [Own your data](own-your-data.md#what-stays-at-openai).

Claude straight from Anthropic has no EU option: inference runs worldwide or in the US, and data at rest stays in the US. See [Anthropic directly](recipe-eu.md#anthropic-directly).

## 4. The conversation handle in the browser

To show a conversation again after a reload, the chat keeps a resume token in `localStorage`. It is encrypted, the browser can't read what's inside, and it works for 30 days after the last answer. Whoever holds it can continue that conversation and see its history. A signed-in visitor's conversation also needs that user's identity token.

Where it sits decides who can read it:

| How the chat is shown | Where the token sits | Who else can read it |
| --- | --- | --- |
| The script-tag widget, and your own page in its iframe | The iframe's storage, on your askdare app's origin | No script of the host site: the browser keeps origins apart, and the iframe's strict Content Security Policy keeps foreign scripts out of the chat |
| The chat inside your page (`Root`, `DefaultChat` from `@boldare/askdare/react`) | Your page's own storage, next to your other entries | Every script on that page, including an XSS on your app, tag managers and third-party tags. It can also read the conversation on screen and, for signed-in visitors, the identity token in the page |
| Your own chat on `useChat` with `@boldare/askdare-ai-sdk`, or on an AG-UI client with `@boldare/askdare-ag-ui` | Your page's own storage, under the same `localStorage` key as a chat inside your page | The same as a chat inside your page |

An attacker who copies the token can continue the conversation from anywhere and read it, until the token expires or the visitor starts a new conversation. This is the trade-off of a chat inside your page: no iframe between your page's scripts and the chat. It is in the [threat model](https://github.com/boldare/askdare/blob/main/THREAT_MODEL.md) as T3 and T23.

- On pages that run scripts you don't fully trust (ads, tag managers with third-party tags), use the widget.
- Give pages with the chat inside them a strict Content Security Policy ([React](react.md#content-security-policy)).
- If you suspect a leak, rotate `CHAT_SECRET` without `CHAT_SECRET_PREVIOUS`: every resume token stops working at once, and visitors start new conversations ([Rotating secrets](privacy.md#rotating-secrets)).
- Mention the entry in your privacy notice either way.

## 5. Accessibility

The [European Accessibility Act](https://eur-lex.europa.eu/eli/dir/2019/882/oj/eng) (Directive (EU) 2019/882) applies from 28 June 2025. Among other services, it covers e-commerce services offered to consumers; microenterprises that provide services are exempt (Article 4(5)). The harmonised standard, ETSI EN 301 549, moved to WCAG 2.2 in version V4.1.1 (2026-09).

askdare's widget and default skin target WCAG 2.2 AA, and every change runs axe with the WCAG 2.2 AA rules in Chromium, Firefox and WebKit and on a phone viewport ([Support](support.md)). The dated conformance statement, with its scope, method, the manual review and the known limitations, is [Accessibility](accessibility.md). If you build your own markup or restyle the chat, its accessibility is yours to check.

## 6. Moderation and guardrails

OpenAI's own safety systems apply to every bot. On top of them, askdare offers three server-side controls, all off by default ([ADR-0019](adr/0019-compliance-and-guardrails.md)):
- **`moderation`:** OpenAI moderation of visitors' messages, of answers, or both, with the categories that block and the text visitors see as options.
- **`onInput` and `onOutput`:** your own rules, which allow, block or redact a message before the model sees it, or an answer before the visitor does. While answers are checked, they are held back until complete, so a blocked one never reaches the browser.
- **`toolResults: 'untrusted'`:** tool results reach the model marked as third-party data, which hardens tools that return text from outside your control against prompt injection.

A blocked turn ends with the `content_blocked` error, and nothing blocked or redacted is logged as content. Which controls a bot needs, and how strict they are, is your decision: see [Guardrails](guardrails.md).

## 7. Bot protection

By default, rate limits and daily token budgets bound what an abuser can spend ([Going public](going-public.md#3-bot-configuration), [Costs](costs.md)). Two options make that stricter, and both are off until you turn them on ([ADR-0019](adr/0019-compliance-and-guardrails.md)):

- **A human check.** With `security.humanVerifier: turnstile({ siteKey })`, visitors pass Cloudflare Turnstile before a chat session starts, and the server checks the token with Cloudflare ([Configuration](configuration.md#human-check)). Turnstile runs Cloudflare's script in the chat, with the chat's access to the page it runs in (the widget's iframe, or your own page for a chat inside it), and sends Cloudflare data about the visitor's browser, including the IP address, so Cloudflare becomes a processor to name in your privacy notice. Anonymous visitors meet the check at their first action (a message, an upload, or loading a stored conversation); on a page that signs visitors in with `askdare('identify')`, the check shows as the chat loads. Whether the check needs consent where you operate, for example under the ePrivacy rules on reading from a visitor's device, is for your legal advisers. askdare never sends Cloudflare the conversation or the visitor's identity.
- **Shared counters required.** With `limits: { requireSharedStore: true }`, the route refuses to start without a shared store, so limits can't silently become per instance ([Custom stores](custom-store.md#the-shared-flag)).

## 8. Hosting outside Vercel and Heroku

askdare is tested on Vercel and Heroku. Other hosts that run a Next.js app on Node.js should work, but aren't tested ([Support](support.md)). Whatever the host, it receives every request, with the visitor's IP address, and keeps logs by its own settings: name it in your privacy notice.

**What the host has to provide:**

- **The Node.js runtime,** Node.js 22 or 24.
- **Streaming without buffering.** Answers arrive as `text/event-stream`; a proxy that buffers them delivers each answer at once at the end. askdare sends `X-Accel-Buffering: no` for nginx.
- **Long requests.** An answer can take up to the bot's `limits.turnTimeoutMs`, 120 seconds by default. The host and every proxy in front of it must keep the connection open that long. askdare sends a byte every 15 seconds, so idle timeouts above that are enough.
- **A proxy that sets `X-Forwarded-For`.** Never expose `next start` directly to the internet: clients could then choose their own IP and per-IP limits stop working. Set `limits.trustProxy` to the number of proxies in front of the app ([Deployment](deployment.md#behind-another-proxy-or-cdn)).
- **A shared store for limits** when more than one instance serves traffic ([Going public](going-public.md#4-rate-limits-across-instances)).

**Docker or a VM with `next start`.** Run `next build` and `next start` (or the standalone output) behind nginx, Caddy or a load balancer that sets `X-Forwarded-For` and doesn't buffer the stream. One container works with the default in-memory limits; with several, use a shared store.

**OpenNext.** On AWS Lambda, the function must run on Node.js with response streaming on, and with a timeout longer than `turnTimeoutMs`, at every layer in front of it as well. Every concurrent Lambda instance has its own memory, so use a shared store. The Cloudflare adapter runs the app on Workers, which isn't Node.js: it isn't supported.

**Edge runtimes won't work.** askdare supports only the Node.js runtime. Don't set `export const runtime = 'edge'` on the chat route, and don't deploy it to a platform that runs only edge or worker functions.

## Sources

- AI Act: [Regulation (EU) 2024/1689](https://eur-lex.europa.eu/eli/reg/2024/1689/oj/eng), Articles 3(3), 50, 111 and 113; [consolidated text of 27 July 2026](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02024R1689-20260727).
- Article 50: the Commission's [guidelines](https://digital-strategy.ec.europa.eu/en/library/guidelines-transparency-obligations-providers-and-deployers-ai-systems) of 5 November 2026 ([C/2026/6005](https://eur-lex.europa.eu/eli/C/2026/6005/oj)), and the [Code of Practice on Transparency of AI-Generated Content](https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content) of 10 June 2026, Section 1 and the glossary.
- OpenAI on watermarks: [Our approach to EU text provenance rules](https://openai.com/index/eu-text-provenance/), updated 8 December 2026, and [Provenance signals in OpenAI-generated content](https://help.openai.com/en/articles/8912793-provenance-signals-in-openai-generated-content).
- W3C AI Content Disclosure Community Group: [AI Content Disclosure](https://w3c-cg.github.io/ai-content-disclosure/), Final Community Group Report of 9 October 2026.
- Digital Omnibus on AI: [Regulation (EU) 2026/1744](https://eur-lex.europa.eu/eli/reg/2026/1744/oj/eng), in force since 27 July 2026.
- GDPR: [Regulation (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng), Articles 5, 13, 17, 28, 45 and 46.
- ePrivacy Directive: [Directive 2002/58/EC](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:02002L0058-20091219), Article 5(3), as amended by Directive 2009/136/EC.
- European Accessibility Act: [Directive (EU) 2019/882](https://eur-lex.europa.eu/eli/dir/2019/882/oj/eng), Articles 2, 4(5) and 31.
- [ETSI EN 301 549 V4.1.1 (2026-09)](https://www.etsi.org/deliver/etsi_en/301500_301599/301549/04.01.01_60/en_301549v040101p.pdf), Accessibility requirements for ICT products and services.
- OpenAI: [Data Processing Addendum](https://openai.com/policies/data-processing-addendum/), [Data controls](https://developers.openai.com/api/docs/guides/your-data), [Data residency](https://developers.openai.com/api/docs/guides/data-residency), [Safety best practices](https://developers.openai.com/api/docs/guides/safety-best-practices#implement-safety-identifiers).
- Anthropic, as ADR-0047 read them on 2026-12-24: [Data Processing Addendum](https://www.anthropic.com/legal/data-processing-addendum), [sub-processors](https://trust.anthropic.com/subprocessors), [data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention), [data residency](https://platform.claude.com/docs/en/manage-claude/data-residency).
