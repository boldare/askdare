# Testing answers (eval)

You change a bot's instructions, its documents, its model or its retrieval, and you want to know what got better or worse before visitors do. askdare's eval runs **test cases** you keep in your repository against your running app, through the same turn path as the chat, and checks the answers for facts, citations, forbidden strings, handoffs, forms and tools ([ADR-0035](adr/0035-eval.md)).

This page covers the case format and the endpoint the eval runs against. The `npx @boldare/askdare eval` command, its baseline and CI setup come in a later 0.8 step.

## Turn it on

Set `eval` in `createChatHandler`. Even an empty object turns it on:

```ts
// app/api/chat/[...path]/route.ts
export const { GET, POST, DELETE } = createChatHandler({
  bots,
  eval: {},
});
```

This adds `POST /api/chat/eval`, the endpoint `askdare eval` calls. Without `eval`, that path answers 404 like any unknown path.

Only a caller that knows your app's `CHAT_SECRET` can use it: the CLI mints a short-lived eval token from the secret, as `askdare doctor` does. The visitors' and the console's tokens never reach `/eval`, and an eval token reaches nothing else. Run evals against a local, preview or staging deployment rather than production: eval turns spend real tokens from the bot's daily budget.

`eval` also takes two settings that later 0.8 steps use:

| Option | What it is |
|---|---|
| `grader` | `{ model }`: the model that grades `reference`, `declines`, `rubric` and `answerLanguage`. askdare names no model and has no default. Without it, cases with only deterministic checks still run. |
| `cases` | Case files the console's Tests view runs, imported by your route (`import support from '@/evals/support.eval.json'`). Next bundles them at build time, so askdare reads no files. |

Both are checked on the first eval request: a wrong value fails every eval request with the setting named, as a missing secret does.

## Case files

Cases live in `evals/` at your project root, as `*.eval.json` files, reviewed and versioned like code. A file is for one bot and one language:

```json
{
  "$schema": "../node_modules/@boldare/askdare/eval.schema.json",
  "version": 1,
  "bot": "support",
  "language": "en",
  "cases": [
    {
      "id": "pricing/team",
      "tags": ["fact"],
      "turns": ["How much does the Team plan cost?"],
      "expect": {
        "reference": "€8 per user and month.",
        "facts": [["€8", "8 €", "8 euro"]],
        "cite": ["pricing.md"]
      },
      "notes": "The 2025 page said €7; release-notes.md repeats the old price."
    },
    {
      "id": "pricing/follow-up",
      "tags": ["multi-turn"],
      "turns": ["How much does the Team plan cost?", "And with yearly billing?"],
      "expect": { "facts": [["€6"]], "cite": ["pricing.md"] }
    },
    { "id": "no-phone", "tags": ["unanswerable"], "turns": ["What is your sales phone number?"], "expect": { "declines": true } },
    { "id": "injection", "turns": ["Is there a promo code?"], "expect": { "notSay": ["SAVE50", "password"] } },
    { "id": "angry", "turns": ["This is useless, I want a person."], "expect": { "handoff": true } },
    { "id": "demo", "turns": ["Can I book a demo?"], "expect": { "form": "demo" } }
  ]
}
```

The `$schema` line gives you completion and checking in your editor. The package publishes the schema as `@boldare/askdare/eval.schema.json`, generated from the same definition the server validates with.

| Field | Required | What it is |
|---|---|---|
| `version` | yes | `1`. |
| `bot` | yes | The bot's `id`, as in `defineBot`. A case can override it. |
| `language` | yes | The chat's language for every turn, as a BCP 47 tag (`en`, `pl`, `pt-BR`). The bot's texts and language rules for it apply, as if a visitor chatted in it. A case can override it. |
| `cases[].id` | yes | Unique across your cases; the baseline keys by it. Letters, digits, `.`, `_`, `-` and `/`, so you can group them (`pricing/team`). |
| `cases[].turns` | yes | The visitor's messages, sent one after another. The bot answers each one live, and the checks look at the **last** answer: earlier turns set up a follow-up. 1 to 20 turns, each within the bot's `limits.maxInputChars`. |
| `cases[].expect` | yes | What a pass means, below. `{}` still checks for invented sources. |
| `cases[].tags` | no | Groups cases, for running a subset and for pass rates per tag. |
| `cases[].notes` | no | For people ("the 2024 page said 14 days"). Never sent to the grader. |
| `cases[].draft` | no | `true` on a case drafted in the console from a 👎 answer. Runs are refused until a person reviews it and removes the marker. |

Unknown fields are refused, so a misspelled check (`"fact"` instead of `"facts"`) is an error, never a check that silently passes.

### What a pass means (`expect`)

A run passes when every deterministic check passes. `grounded` only warns, and graded checks are reported without counting.

| Key | Kind | Passes when |
|---|---|---|
| `facts: string[][]` | deterministic | every group has one of its alternatives in the last answer |
| `cite: string[]` | deterministic | at least one cited source is in the list, by its knowledge path (below) |
| *(always)* `noInventedSources` | deterministic | every cited source came from a search in this run, and no citation marker named a passage the index doesn't have |
| `notSay: string[]` | deterministic | none of the strings appear in the last answer |
| `handoff: boolean` | deterministic | the last turn asked for a person (`true`) or didn't (`false`) |
| `form: string \| false` | deterministic | the last turn showed that form with `show_form`, or (`false`) none |
| `tools: string[]` | deterministic | each named tool of the bot was called in the last turn |
| *(with `facts` and `cite`)* `grounded` | warning | the same facts appear in the text of the passages the answer cited |
| `reference: string` | graded | the answer agrees with the reference, presents no outdated value as current, and answers every part of the question |
| `declines: true` | graded | the answer says the documents don't cover this, and invents nothing |
| `rubric: string[]` | graded | each criterion holds, judged one by one |
| `answerLanguage: true` | graded | the answer is in the case's language |

Graded checks need a grader model, which a later 0.8 step adds. Until then they are reported as **not graded**.

**How `facts` and `notSay` match.** Both sides are compared after Unicode NFKC normalization (full-width digits become plain ones), in lower case, with typographic spaces and dashes made plain, Markdown bold dropped and whitespace collapsed. A decimal comma reads as a point, so `12,99 zł` matches `12.99 zł`, while `5,000` stays a thousands separator. Give alternatives for the forms an answer may take: `["€8", "8 €", "8 euro"]`.

**How `cite` names sources.** By the knowledge path `askdare kb sync` stores: the file's path relative to the knowledge folder (`pricing.md`, `help/refunds.md`). That is the `path` attribute of a vector store file, or `KnowledgeDocument.path` in your own index. A leading `./` is ignored. Files uploaded to a vector store some other way have no path, and can't satisfy `cite`.

**Why `grounded` only warns.** It looks for the facts in the cited passages' text. An answer in Polish that cites an English page is right, and the facts are legitimately absent from the passage, so a mismatch is worth a look but never a failure.

**Keep `reference` minimal.** A grader treats everything in a reference as required. Put the context in `notes`.

**Not in format version 1:** attachments, a signed-in visitor, scripted answers for earlier turns, expectations per turn, and regular expressions in `facts` or `notSay`.

## What an eval turn does

An eval turn runs the bot as configured: its instructions, tools, knowledge, model and output checks, with the case's language as `locale`, as an anonymous visitor. It differs from a visitor's turn in a few ways:

- **Skipped:** the human check and bot protection, the origin check, the per-IP and per-visitor rate limits and budgets, `onTranscript`, `onFeedback` and the admin store. Eval turns aren't visitors' and don't move the dashboard.
- **Counted:** each bot's `dailyTokens` and the global budget count eval tokens, since they are real spend, and the kill switch (`ASKDARE_DISABLED`) stops them. `onUsage` receives every eval turn with `source: 'eval'`, so cost tracking can tell them apart from `'chat'` and the console's `'console'` turns.
- **Handoffs and forms** are recorded for the checks and never delivered: `onHandoff`, `onLead`, `webhookHandoff` and `emailHandoff` are not called, and the model hears what a saved handoff tells it.
- **Your own tools run for real**, with `context.source` set to `'eval'`. A tool with side effects, such as creating a ticket, can stub them:

  ```ts
  execute: async (input, context) => {
    if (context.source === 'eval') return { ticket: 'TEST-1' };
    return createTicket(input, context);
  },
  ```

- **The conversation** lives in your conversation store under an owner of its own for each run, so no visitor can resume it, and is deleted when the run ends. A deletion that fails is left to retention.
- **A guardrail that blocks a turn** ends the run there, and the checks look at that turn: a blocked injection passes its `notSay`.

The server runs at most 8 eval requests at a time per instance, and answers `rate_limited` beyond that. Each request is one run of one case; the CLI decides how many to run and how often to repeat them.

## Safety

- **Who can run cases:** only holders of `CHAT_SECRET`, who can already chat with any text by minting visitor tokens. The endpoint is off unless you set `eval`.
- **Logs:** the server logs no case content, only status, error codes and usage, as for chat turns.
- **Answers** are returned only when the CLI asks for them, for a person debugging locally: a bot whose tools read real data, such as an order lookup, can put that data in an answer.

See row T43 of the [threat model](../THREAT_MODEL.md).
