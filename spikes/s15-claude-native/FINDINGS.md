# Spike S15: Claude natively, live results

- **Date:** 2026-12-25
- **Task:** [ADR-0047](../../docs/adr/0047-native-adapters-and-state.md), decision 9: four questions before the Claude adapter is built
- **Models** (named only in this spike): `claude-haiku-5-5`, `claude-sonnet-5-6`, `claude-opus-5-6`, on `api.anthropic.com`, with `@anthropic-ai/sdk` 1.25.0
- **Cost:** **2.32 USD** in 912 paid requests, at list prices: Haiku 0.09, Sonnet 0.80, Opus 1.43. The cap was 9 USD.
- **Data:** `results.json` holds the last run of each experiment, `fixtures/` one stream of each shape for the adapter's tests. Signatures and IDs are removed. How to run it: [README.md](README.md).

## Answers

| # | Question | Answer |
| --- | --- | --- |
| 1 | Do decision 3's rules hold with no 400? | **Yes, on all three models**, in 19 of 19 scenarios each. Our hash left out exactly what Anthropic's `drop_block` drops, in 28 of 28 comparisons. Rule 3 needs a correction (see below) |
| 2 | Reply options, the last step, citations | **Options before the answer work, after it they lose answers. The last step needs its note.** Our `[k…]` markers are as good as `search_result` and cost 40 to 45% less |
| 3 | Is a conversation usable after a refusal? | **Half answered.** Leaving a turn out works (12 of 12), but no refusal came, so a real one is still untested |
| 4 | Are 1,024 output tokens enough? | **For Sonnet and Opus yes, for Haiku barely.** One of 36 answers at that limit was cut off |

## 1. The prefix check

The experiment first edits a history on purpose. All three models refused that, so the other results count. Every scenario had thinking in it.

| Scenario | Our request | All thinking sent back unchanged |
| --- | --- | --- |
| Nothing changed; tools in another order; notes after or during a turn; content read back from Postgres `jsonb` | 200, all thinking kept | 200 |
| Instructions A to B, B one turn later, A to B to A, new ones every turn | 200 | 400 |
| Tool description changed, tool added, file gone | 200 | 400 |
| After rule 6's one retry | 200, the retry was answered | 400 |
| Last step's note, then the next turn | 200 | 400 on Haiku. Sonnet and Opus didn't think in that step, so nothing was at stake there |
| Oldest thinking left out, the rest kept | 200 | 200 |
| Another model for one turn, and back | 200 | 200 |

- **No beta header is needed.** Our requests pass with Anthropic's default settings too. `drop_block` would do the same work, so it stays unused.
- **Haiku 5.5 doesn't enforce the check by default.** Without the beta setting it accepted the edited history; Sonnet and Opus answered 400. A test on Haiku alone would miss a broken prefix.
- **Token counting runs the same check for free,** with the same error text. The adapter's live test can use it.
- **Other models' thinking can be sent.** Haiku drops what it can't read (`model_binding_mismatch`), and after the switch back both its thinking and the earlier one are accepted. Leaving it out works as well, so rule 2 needs no exception.

**Where a `system` message may stand** (free requests, the same on all three models):

| Order | Result |
| --- | --- |
| user, system · user, system, system · user, user, system · tool result, system | accepted |
| user, system, **user** | 400: `role 'system' must precede an 'assistant' message or end the array` |
| assistant, **system**, user | 400: `role 'system' must follow a 'user' message` |

So a note can't go "directly after the visitor's next message" when they send several in a row. It has to go after the last of them.

**Does the model act on a note?** A stored note said that nobody joined and a person will reply by e-mail; the visitor asked "So, is anyone coming?".

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| Note alone | 3 of 6 (0 of 3 in an earlier run) | 6 of 6 | 6 of 6 |
| With a first line, "This app received the following while the visitor was writing." | 6 of 6 (3 of 3 earlier) | 6 of 6 | 6 of 6 |

## 2. Reply options, the last step, citations

### Reply options

Five questions per variant.

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| Asked for before the answer | 5 of 5 | 5 of 5 | 5 of 5 |
| Asked for after the answer | 5 of 5 | **2 of 5** | **1 of 5** |

- **After the answer, Sonnet and Opus often call the tool first and then write nothing:** 6 of 10 answers were empty, and one was only a closing sentence. (`results.json` counts that one as answered.)
- **Haiku writes the options in the same response as the answer,** whichever way it is asked. That ends the turn, so it needs no extra call.
- On Sonnet and Opus the extra call costs about a second: the first text came after 3.0 s and 3.9 s, against 1.9 s and 3.1 s for similar questions without options.

### The forced last step

`tool_choice: none`, 1,024 tokens. "Answered" means text that can be shown to a visitor, judged by reading it.

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| At step 1, with the note | 4 of 4 | 4 of 4 | 4 of 4 |
| At step 1, without | 0 of 4 | 0 of 4 | 0 of 4 |
| After a tool result, another tool still needed, with the note | 5 of 5 | 5 of 5 | 5 of 5 |
| The same, without | 0 of 5 | 0 of 5 | 0 of 5 |
| The same, note as text in the user message | 5 of 5 | 5 of 5 | 5 of 5 |

- **Without the note, Sonnet and Opus return an empty answer** with `end_turn`. Haiku writes the call as text (`[Calling get_exchange_rate for EUR to PLN]`), or things like `NaN`.
- **Haiku does read a `system` note after tool results,** which the docs left in doubt. The text variant isn't needed.
- When the tools had already given everything, all models answered with or without the note.

### Citations

Four questions the documents touch on, and one they don't.

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| Answers with a source, markers / `search_result` | 4 / 4 of 4 | 4 / 4 of 4 | 4 / 4 of 4 |
| Invented sources | 0 / 0 | 0 / 0 | 0 / 0 |
| Cost of the five answers, USD | 0.0017 / 0.0029 | 0.031 / 0.058 | 0.072 / 0.128 |
| Median time to first text, s | 2.1 / 2.2 | 1.9 / 2.5 | 3.1 / 4.1 |

- With `search_result`, Sonnet and Opus rephrase more freely, because the quote is attached separately.
- Once, with markers, Haiku said the documents have no support hours, though they do. That is an error in the answer, not an invented source.
- Asked about an office in Berlin, every model said it didn't know.

## 3. After a refusal

- **No refusal came** in 18 tries of the case S6a saw refused (a last step without its note). Those answers are now empty or malformed instead. Anthropic documents no way to trigger one for a test, and the spike wrote no harmful prompt to get there.
- **What follows a refusal works.** With a marker set by hand, all 12 requests passed the strict check, and no answer repeated anything from the turn left out. The models said that an earlier message was left out, which is what the note tells them.
- **Still open:** that a real refusal's turn, once left out, stops further refusals. Anthropic's docs say so. The adapter's tests can only replay the documented event.

## 4. The output limit

Six longer questions per cell. The figures are the most output tokens in one response, thinking included.

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| Low effort, limit 1,024 / 4,096 | 799 / 949 | 593 / 617 | 649 / 659 |
| Medium effort, limit 1,024 / 4,096 | **1,024 (one cut off)** / 1,029 | 688 / 753 | 668 / 677 |

- No answer was empty because of thinking.
- High effort and longer answers weren't tested here. A limit costs nothing until it is used.

## What a chat costs

S6a's 20 questions in one conversation, at low effort, with knowledge, tools, reply options and caching.

| | Haiku | Sonnet | Opus |
| --- | --- | --- | --- |
| Cost, USD | 0.0035 | 0.056 | 0.19 |
| Input read from the cache | 96% | 95% | 96% |
| Median time to first text, s | 0.9 | 0.8 | 3.0 |
| Turns with reply options | 3 of 20 | 2 of 20 | 17 of 20 |
| Items stored, KB (native content) | 79 (58) | 80 (59) | 106 (75) |

Opus is slower mainly because it offers options on almost every turn, and each costs a call before the answer. Without tools its first text came in 0.7 s.

## Errors seen live

**An Anthropic account without credits answers 400,** not 402: `invalid_request_error`, "Your credit balance is too low to access the Anthropic API". Token counting is refused the same way, but `GET /v1/models` still answers 200. So the endpoint that ADR-0047 gives `doctor` reports a working bot that can't answer anyone.

## Proposed changes to ADR-0047

Proposals only; the maintainer decides.

1. **Decision 3, rule 3:** notes go after the **last** of the visitor's messages before the next answer, not after the next one.
2. **Decision 3, rule 4:** every note starts with a fixed line such as "This app received the following while the visitor was writing." Haiku needs it, the others don't mind.
3. **Decision 3, rule 5:** say that the last step's note is required, and what happens without it.
4. **Decision 3, rule 2, two details:** tools are hashed sorted by name, and a missing older block doesn't make a later one invalid. Switching models needs no rule of its own.
5. **Decision 3, `drop_block`:** close the question. The hash does the same without a beta.
6. **Decision 4, reply options:** keep "before the answer", and correct the cost: about 1 s on Sonnet and Opus, no extra call on Haiku.
7. **Decision 4, knowledge:** close the question and keep the `[k…]` markers.
8. **Decision 4, output limit (new):** the Claude adapter defaults to 4,096 tokens, and the forced last step keeps 1,024.
9. **Decision 4, errors:** a 400 with "credit balance is too low" means `bot_unavailable`.
10. **Decision 4, `doctor`:** the table names only the models endpoint. Add one free token count per bot, with a `system` message in it, as decision 3 already asks. It also finds an empty account.
11. **Decision 4, two cases to add:** an answer cut off inside a tool call is stored without that call, or the next request is refused. An empty `end_turn` is treated as an error, not shown as an empty answer.
12. **Decision 9, the live test:** run the prefix check on Sonnet or Opus, or on Haiku with the strict beta setting. On Haiku's defaults a broken prefix goes unnoticed.
13. **"What isn't confirmed":** a real refusal, and output at high effort.

## Limits of this spike

- **Small samples:** 4 to 6 runs per cell, English questions, one bot. Differences of one or two runs mean little; 0 of 9 against 9 of 9 does.
- **Times** come from one machine on one afternoon.
- **One request lost its connection** (Sonnet, output limit). Its worst case, 0.02 USD, is still counted in the cost, and that experiment ran again in full.
- The first Haiku run counted malformed last steps as answered and priced the conversation too high. Both were fixed before Sonnet and Opus ran.
