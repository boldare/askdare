# Spike S15: Claude natively, before the adapter is built

Answers the four questions of [ADR-0047](../../docs/adr/0047-native-adapters-and-state.md), decision 9, on Haiku 5.5, Sonnet 5.6 and Opus 5.6. It is throwaway code: nothing in the library imports it. `FINDINGS.md` follows after the live run.

**State:** the code is ready and passes its self-test against a local fake. On 2026-12-24 the free checks ran with a real key: it reads all three models, but its account had no credits, so nothing paid was sent.

## Run it

```bash
npx -y pnpm@12.16.1 install --ignore-workspace
```

1. In the Claude Console, create a workspace for this spike with a spend limit of 10 USD, and a key in it.
2. Copy `.env.example` to `.env` in this folder and put the key after `ANTHROPIC_API_KEY=`. Git ignores the file. Don't set the variable in your shell: it would win over the file, and other tools would use it too.
3. Run everything:

```bash
node --env-file=.env s15.ts
```

It first checks the key and the models with free requests, and stops there if a model can't be read. Then the cheapest model goes first. One model or experiment: `node --env-file=.env s15.ts --models=haiku prefix laststep`. The free checks alone: add `--preflight`.

Results are merged into `results.json`, and one stream of each shape goes to `fixtures/` for the adapter's tests, without signatures. Look through both before committing them.

## Cost

- **Expected: 3 to 5 USD.** The dry run comes to about 2 USD in some 670 paid requests, with made-up answer lengths. Real thinking at high effort is longer.
- **Cap: 9 USD across all runs,** in `ledger.json`. Before a request leaves, its worst case is reserved; if that would pass the cap, nothing is sent. A request that breaks off keeps its reservation. Deleting the file starts the count again.

## What each experiment answers

| Experiment | Question |
| --- | --- |
| `prefix` | 1. Do decision 3's rules pass the prefix check: changed instructions and tools, a missing file, notes after and during a turn, the last step's note, content read back from Postgres, another model? Is what our hash leaves out what `drop_block` drops? |
| `notes` | 1 and 2. Does the model act on a note after the visitor's message, and does an opening line help? |
| `laststep` | 2. Does the forced last step end in an answer, with the note, without it, and on Haiku with the note as text after the tool results? |
| `replies` | 2. `suggest_replies` before the answer or after it |
| `citations` | 2. askdare's `[k…]` markers or Claude's `search_result` blocks |
| `refusal` | 3. Is a conversation usable after a refusal once the declined turn is left out? |
| `limit` | 4. Are 1,024 output tokens enough, with thinking in them? |
| `conversation` | What S6a's 20 questions cost on each model |

- **`prefix` proves itself first.** It edits a history on purpose, and that has to be refused. If it isn't, the experiment stops and says that nothing else would count. A scenario with no thinking in it is reported as inconclusive.
- **`refusal` may stay unanswered.** Anthropic's docs name no way to be declined on purpose, and the spike writes no harmful prompt to get there. It repeats the case that S6a saw refused, a last step without its note.
- **Postgres:** with `S15_DATABASE_URL` in `.env`, items go through a real `jsonb` column of a temporary table. Without it, the spike orders keys as `jsonb` does.

## Found while writing it

To check in the live run, then to settle in ADR-0047:

1. **Notes with several visitor messages in a row.** Claude refuses a `system` message followed by a user turn. In a live chat, or after a failed turn, notes therefore go after the last of those messages, not after the next one as rule 3 says.
2. **Another model and back.** The docs don't say whether a thinking block remembers the one before it as sent or as read. If as read, rule 2 breaks: Haiku can't read Sonnet's thinking, so its own no longer fits when the bot returns to Sonnet. The experiment runs both ways: send another model's thinking (marked `OPEN`), or leave it out.
3. **The oldest thinking may go.** After the one retry (rule 6), later blocks still name a block that is no longer sent. The docs allow it, so the hash compares the chain only while an earlier block is still there.
4. **An answer cut off in a tool call** has to be stored without that call, or the next request is refused.
5. **An account without credits answers 400** `invalid_request_error` ("Your credit balance is too low…"), not 402, and refuses token counting too (seen live). ADR-0047's error table has to know it as a configuration error, and `doctor` can't find it with the models endpoint alone, which still answers 200.

## Files

`guard.ts` (spend), `adapter.ts` (the port and decision 3), `bot.ts` (the bot and a cut-down turn loop), `experiments.ts`, `s15.ts` (the command), `fake.ts` (a local Messages API with its own prefix check), `selftest.ts`.

```bash
node --test selftest.ts   # the spike's own checks, on the fake
node s15.ts --fake        # everything, on the fake: no key, no cost
```
