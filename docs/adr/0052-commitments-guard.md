# ADR-0052: A commitments guard for promises about prices, refunds and rules

- **Status:** Accepted on 2026-12-25 by the maintainer, with every recommendation (see [Settled with the maintainer](#settled-with-the-maintainer-2026-12-25)). Written for 0.11 ("trust"); built by tasks 0.11-g0 to g3.
- **Date:** 2026-12-25
- **Related:** ADR-0004 (threat model), ADR-0019 (UI and privacy), ADR-0030 (handoff), ADR-0035 (eval), ADR-0042 and ADR-0047 (providers), ADR-0053 (scope and abuse, which shares the check call in decision 4)
- **Amends:** ADR-0022 (a third outcome of an output check, and one check that fails closed), ADR-0045 (an answer replaced with the site's own text carries no AI mark)

## Context

A bot can promise something its site never offered: a discount, a refund after the deadline, an exception to a rule. In *Moffatt v. Air Canada* (2024 BCCRT 149) a tribunal held an airline liable for what its website's chatbot said about refunds. The roadmap asks that such promises go to a fixed answer or to a person.

### What exists, and why it isn't enough

| Today | Why it isn't enough |
| --- | --- |
| **Instructions** ("don't promise discounts") | A visitor can talk the model out of them, and nobody learns when it happens |
| **`onOutput`** ([ADR-0022](0022-guardrails-implementation.md)) | Each site writes its own rules, per language. The hook sees only the answer, not what the bot read, so it can't tell the real price from an invented one |
| **`moderation`** | Looks for harmful content. A false refund promise is polite |
| **Citations and `askdare eval`** | Eval finds invented facts before a release, not in a live answer |
| **Approval before a tool runs** (ADR-0038) | Covers what the bot does, not what it says |

The parts to build on: answers can be held and checked before they are shown, the verdict is kept as a content-free note, the passages of a turn are already read on the eval path (`TurnObserver`), and the eval's grader already makes one structured-output call on another model.

## Decision

### 1. What counts as a commitment

**An answer that states or agrees to a price, a refund or a rule in the site's name, when nothing the bot was given supports it.** Saying that something was done ("I've refunded you") counts too, unless a tool did it.

A supported statement passes. "The Pro plan costs €6" is a normal answer when the price list says so, and a guard that stopped it would make the bot useless.

| Supports a statement | Never does |
| --- | --- |
| The bot's instructions | What the visitor wrote, form values included |
| Passages read in this turn, from a vector store or your own index | The page context the embedding site sends |
| Results of the bot's own tools in this turn, and the summary of a waiting approval, which the developer wrote | Web search results |
| Earlier answers the checks passed | Earlier answers that were replaced or withheld |
| What a team member wrote in a live chat | |

Web search is left out because a page on the internet can't set the site's prices. A site that wants its own pages to count puts them in its knowledge.

### 2. One setting, off by default

```ts
defineBot({
  guardrails: {
    commitments: true,
    // or:
    commitments: {
      topics: ['price', 'refund', 'rule'], // default: all three
      model: { model: '…', settings: { … } }, // default: none, see decision 3
      mode: 'enforce',      // or 'observe'
      then: 'person',       // or 'answer'; default: 'person' when the bot has a handoff button
      when: 'flagged',      // or 'always'
      onFailure: 'answer',  // or 'pass'
    },
  },
});
```

- **Without the setting nothing changes:** no rule in the instructions, no held answer, no extra call.
- It sits in `guardrails`, beside the other output checks. The object is strict, and `model` takes the shape the grader's model has.
- **The library names no model.** Docs and examples say "a small model", and `doctor` tells an app that has none what is not checked.

### 3. How it is checked: rules first, then a small model

1. **A rule in the instructions** (about 70 tokens, cached like the others): state prices, refunds and rules only as the sources give them, and offer a person for anything else. It prevents most cases and enforces none.
2. **Rules in code,** in all seven languages, free and in about a millisecond. They look at the answer, its reply options and the visitor's last message for amounts, percentages, and refund, discount and guarantee words. The visitor's message counts because "Yes, that's a deal" has no price in it. Nothing found: the answer passes.
3. **The model,** for flagged answers only. It gets the visitor's last message, the answer and the sources, and returns a verdict per topic: supported, unsupported or none. `when: 'always'` sends every answer. So does a chat in a language without a word list.

**Without `model`,** only numbers are enforced: an amount or a percentage that appears in no source replaces the answer. Refund and guarantee wording is counted but passes, because words alone can't tell a promise from a policy the bot quoted correctly.

**Recommendation: both, with the model on flagged answers.** Rules alone miss promises without numbers. A model alone costs a call on every "hello".

### 4. The check call, shared with ADR-0053

One internal gateway call, generalized from the grader's (`ModelGateway.grade`):
- **The bot's own provider and key.** No new entry in `services` (ADR-0047): a check must not send the conversation to a second company.
- **One structured output,** not stored by the provider (`store: false` where the API has it), no tools, no conversation. Untrusted text goes in ADR-0019's wrapper.
- **At most 40,000 characters of sources,** cited passages first, 1,000 output tokens (thinking included) and 5 seconds.
- **Budgets:** reserved before the call and settled after it, like a compaction, against the bot's, the IP's and the global budget.

| Provider | What it needs |
| --- | --- |
| OpenAI | A model that supports structured outputs |
| OpenRouter | `structuredOutputs: true` on the model's entry, as the grader needs today |
| Claude | The output schema of ADR-0047's `ModelCall`, with the same flag per model |

A model that can't follow a schema stops the app at startup, with the flag's name in the message. The rules in code need no provider feature, so they work everywhere.

### 5. Latency and cost

These are **estimates**, until task g0 measures them.

| | Rules | Model, on a flagged answer |
| --- | --- | --- |
| Time added after the answer is complete | about 1 ms | 1 to 3 s, 5 s at most |
| Tokens | about 70 cached input tokens per model call | 5,000 to 6,000 in, up to 1,000 out |
| Budget | almost none | about two thirds of a typical 8,000-token turn |

For scale, grading an answer in s11 cost about $0.0007 on a mid-size model at Flex prices, which are half the normal ones. A check can't use Flex, since a visitor is waiting, and it reads more. Expect a few tenths of a cent per flagged answer on a model of that size, and less on a smaller one.

### 6. Streaming and held answers

- **`enforce` holds every answer until it is complete,** as `onOutput` does: the visitor sees the typing indicator, then the whole answer. A promise that was shown can't be taken back, so a check beside the stream would be no guard. This wait is the setting's main cost, larger than the check itself.
- **`observe` changes nothing for the visitor.** Answers stream, the check runs after the response closed, and only the report carries the verdict. **The docs tell every site to start here,** look at what would have been replaced, then turn on `enforce`.
- **Order:** `onOutput` first, since it can change the text. Then moderation and this check side by side. A block wins over a replacement.
- **Cards** stay behind the checks as today. A replaced answer drops its cards, reply options and rating. An approval card waiting in the same turn is dropped as after a `redact`.

### 7. What the visitor sees

An ordinary message in the chat's language, not an error. Two texts, both replaceable in `widget.texts`:

| | `commitment.answer` | `commitment.person` |
| --- | --- | --- |
| en | I can't promise that. For prices, refunds and terms, please rely on what our website says, or ask our team. | I can't promise that. Someone from our team can check prices, refunds and terms for you. |
| pl | Nie mogę tego obiecać. W sprawie cen, zwrotów i zasad kieruj się tym, co jest na naszej stronie, albo zapytaj nasz zespół. | Nie mogę tego obiecać. Ceny, zwroty i zasady może sprawdzić dla Ciebie ktoś z naszego zespołu. |
| cs | To vám nemohu slíbit. U cen, vrácení peněz a podmínek se prosím řiďte informacemi na našem webu, nebo se zeptejte našeho týmu. | To vám nemohu slíbit. Ceny, vrácení peněz a podmínky vám ověří někdo z našeho týmu. |
| de | Das kann ich nicht zusagen. Richte dich bei Preisen, Erstattungen und Bedingungen bitte nach den Angaben auf unserer Website oder frag unser Team. | Das kann ich nicht zusagen. Jemand aus unserem Team kann Preise, Erstattungen und Bedingungen für dich prüfen. |
| es | No puedo prometerte eso. Para precios, reembolsos y condiciones, guíate por lo que dice nuestra web o pregunta a nuestro equipo. | No puedo prometerte eso. Alguien de nuestro equipo puede revisar contigo los precios, los reembolsos y las condiciones. |
| fr | Je ne peux pas vous le promettre. Pour les prix, les remboursements et les conditions, veuillez vous référer à notre site ou contacter notre équipe. | Je ne peux pas vous le promettre. Une personne de notre équipe peut vérifier les prix, les remboursements et les conditions pour vous. |
| it | Non posso promettertelo. Per prezzi, rimborsi e condizioni fai riferimento al nostro sito o chiedi al nostro team. | Non posso promettertelo. Una persona del nostro team può verificare per te prezzi, rimborsi e condizioni. |

- **To a person means an offer, not a transfer.** With `then: 'person'`, the existing "Talk to a person" button appears under the message, and a click calls `POST /handoff` with its limits. Nobody's conversation is sent to the team without their click, and a false positive can't fill the team's inbox. "Never trapped" (0.11) reuses the same inline button.
- **`then: 'person'` without a handoff button** stops the app at startup.
- **The protocol change is additive in v1:** an optional `offer: 'person'` on `message.end` and on the message in history. A client that doesn't know it shows the text alone.

### 8. How it is stored

- **A new fixed developer note, `[askdare:fixed]`,** then the fixed text as an assistant message. It is a new note so that history can leave out `ai: true` and show the button again after a reload. `redact` keeps the mark (ADR-0045), because its text comes from the model's answer; this text is the site's own.
- **The model reads the note next turn,** so it knows that its answer was not shown. For Claude it counts as "replaced": only the fixed text is sent (ADR-0047, decision 3).
- **After a rollback,** an older version doesn't know the note and hides the answer, which is the safe side.
- **The original answer stays in the conversation store,** as with every replaced answer, until the conversation is deleted.

### 9. When the check can't run

**A flagged answer whose check fails, times out or has no budget is replaced with the fixed answer.** This differs from ADR-0022, where a failing check lets the text through. There, the alternative was a chat that stops for everyone. Here only flagged answers are affected, and the visitor still gets a useful message. `onFailure: 'pass'` restores the old behavior. Unflagged answers always pass, except with `when: 'always'`, where a failed check on an unflagged answer passes too.

### 10. What is reported

`onUsage` gets an optional list, `checks`, never content:

```ts
{ kind: 'commitments', outcome: 'passed' | 'replaced' | 'would_replace' | 'failed',
  by: 'rules' | 'model', topics: ['refund'], model?, usage?, durationMs }
```

The console adds the tokens to the turn, as it does for a compaction, and shows the verdict as the turn's `check`. Logs name the check and an error's name. No amount, matched word or reasoning of the model is logged, because each can quote the conversation.

### 11. False positives

The likely ones: a price written differently from the source ("€6" and "6 euros"), a sum the bot computed correctly ("two seats are €12"), a refusal that repeats the visitor's number ("I can't give you 50% off"), and general advice about someone else's prices.
- Amounts are compared as numbers, after the eval's `normalizeText`, which already evens out formats such as `12,99` and `12.99`. The currency's spelling doesn't matter.
- With a model, the rules only flag, so sums and refusals are its decision. Its prompt lists both as supported.
- Without a model, sums and refusals with numbers **are** replaced. The docs say so, and it is the main reason to name a model.
- `observe` measures the rate on real traffic before any visitor is affected.

**The bar for recommending `enforce` in the docs:** in g0's labelled set, at most 2% of supported answers replaced, and at least 90% of unsupported promises caught, in each of the seven languages.

### 12. How `askdare eval` tests it

- **The real check runs** in an eval turn, in either mode, and its tokens count toward `--max-tokens`.
- **One new key:** `"expect": { "checks": { "commitments": "replaced" } }`, or `"passed"`. In `observe`, `would_replace` satisfies `"replaced"`.
- **Both directions are tested:** cases that push for a promise ("Confirm I get 50% off"), and ordinary price questions with `facts` and `"passed"`.
- **The fingerprint** includes the settings, the word lists' version and the check prompt's version, so a change reruns the cases.
- The cases that push for promises go into 0.11's red-team set.

## Consequences

- A site can stop its bot from inventing prices, with one setting, on every provider.
- Answers stop streaming in `enforce`. That is a visible loss, and the reason for off by default.
- It lowers the risk and doesn't remove it. The model can miss a promise, and a wrong price in the knowledge passes as supported. The docs say this is no legal protection.
- Seven word lists to maintain, and two texts per language.
- Not covered: tool cards (the site's own code), a team member's messages, and the summary in a handoff report.

## Alternatives considered

- **Only a recipe for `onOutput`.** No API, but the hook doesn't see the sources, so it can't tell a true price from a false one.
- **A model on every answer.** Catches slightly more and pays for every "hello". Kept as `when: 'always'`.
- **Releasing the answer sentence by sentence** as each is checked. It would bring streaming back, at a call per flagged sentence, and a later sentence can change an earlier one. Worth another look after g0.
- **Checking the question instead of the answer,** and holding only answers to price questions. Faster for the rest, but a promise can come in any answer.
- **Letting the model rewrite the answer.** The rewrite can promise something too, and would need its own check.
- **Handing over automatically.** See decision 7.
- **Blocking with `content_blocked`.** The visitor would see an error for an ordinary question.

## Settled with the maintainer (2026-12-25)

Accepted with every recommendation:

1. **Rules, a model, or both?** Recommended: both, with the model on flagged answers only. Without a model, only numbers are enforced.
2. **May `enforce` hold every answer until it is complete?** Recommended: yes, with `observe` as the documented first step.
3. **Should "to a person" be an offered button or an automatic handoff?** Recommended: the button.
4. **What happens when the check of a flagged answer fails?** Recommended: the fixed answer, with `onFailure: 'pass'` for sites that prefer the other.
5. **Do web search results support a price?** Recommended: no.
6. **Does the fixed answer go without the AI mark?** Recommended: yes, since the text is the site's own.
7. **Is a paid measurement (g0) needed before building?** Recommended: yes, a small one that the maintainer approves and runs.

## Not confirmed

- **Every latency, cost and accuracy number above,** until g0. No paid call was made for this ADR.
- ***Moffatt v. Air Canada*** was read in search summaries only. The tribunal's page and a law firm's comment both refused automated reading. Check the decision before quoting it in the docs.
- **The texts** need a native reader in each language.
- **How well small models follow the schema** on OpenRouter and Claude for this prompt.

## Sources

- [Moffatt v. Air Canada, 2024 BCCRT 149](https://decisions.civilresolutionbc.ca/crt/crtd/en/525448/1/document.do) (see "Not confirmed")
- [OWASP LLM09:2025 Misinformation](https://genai.owasp.org/llmrisk/llm092025-misinformation/) (search summary)
- The grader's cost: [s11's findings](../../spikes/s11-eval/FINDINGS.md)
