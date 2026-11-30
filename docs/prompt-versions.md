# Prompt versions

You rewrite a bot's instructions and want to know what the rewrite did: does it cost less, get fewer 👎, hand off less often? askdare lets one bot carry several named versions of its instructions, send a share of new conversations to each, and report which version answered every turn ([ADR-0039](adr/0039-prompt-versions.md)). There is no second bot, no second embed snippet, and the site does nothing.

## Name the bot's instructions

Every bot has a version: its own instructions, named `default` unless you name them.

```ts
// askdare.config.ts
export const support = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL!,
  instructions: supportV1,
  version: 'v1',
});
```

A name is 1–32 lowercase letters, digits or dashes, starting with a letter. It is in every report and admin record, so naming the version is useful even without an experiment: bump it when you edit the instructions (`v1`, then `v2`), and the reports and the dashboard show when the new text took over.

**Change the text, change the name.** askdare can't tell when the text behind a name changed (a function's output can't be fingerprinted), so two texts under one name read as one version in every report. Use each name once in a bot's life.

## Draft a version

Add the new wording under `versions`, next to the bot's own:

```ts
export const support = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL!,
  instructions: supportV1,
  version: 'v1',
  versions: {
    shorter: { instructions: supportShorter },
  },
});
```

A version's `instructions` is a string or a function of the context, as the bot's own. A version replaces the instructions only: the model, tools, knowledge, limits, forms, handoff and widget are the bot's, the same for every version. A bot has at most 10 versions, its own included, all with different names.

Without an experiment the new version answers no visitor. Try it in the admin console's **Playground**: pick it next to the bot, and the conversation runs on it to the end (a new pick starts a new conversation). Playground turns are recorded with `source: 'console'` and the version, and the dashboard leaves them out. The **Bots** view shows every version's instructions and share.

Before giving it visitors, run your [eval cases](eval.md) against the bot, so a version that is cheaper or better rated doesn't also cite worse. Running them against one version with `askdare eval --version <name>` comes in a later 0.8 step.

Run `npx @boldare/askdare doctor` after adding a version: it lists the bot's versions and split, and resolves every version's instructions for an anonymous visitor, so a function that throws for one version fails there and not on a visitor's first message.

## Split new conversations

An `experiment` gives each version a share of new conversations:

```ts
experiment: {
  name: 'shorter-answers',
  split: { v1: 90, shorter: 10 },
},
```

- **Shares** are whole numbers from 0 to 100 that add up to 100, keyed by the bot's `version` and the names in `versions`. A version with 0, or left out, gets no new conversations.
- **By visitor:** a new conversation's version comes from a bucket of 0 to 99, a hash of the bot, the experiment's `name` and the visitor's pseudonym (the `visitor` that `onUsage` reports). The shares become ranges in the split's order: `v1` 0–89, `shorter` 90–99. So the same visitor lands in the same version in every new conversation, and a signed-in user does on every device. A visitor who clears the widget's storage gets a new visitor ID and may land elsewhere.
- **Once per conversation:** a conversation keeps the version it started with, across turns, reloads and signing in.
- **Sealed:** the version is in the conversation's encrypted handles. The visitor can't pick a version, not even for testing, and can't see which one they got. QA uses the playground.

`defineBot` checks the names, the split's keys and the sum, so a bad split fails at startup.

### Changing the split

The experiment is code, so a change takes a deploy. Conversations already started keep their version in every case:

| Change | New conversations |
| --- | --- |
| Shares change, say from 90/10 to 50/50 | Follow the new shares. Since the ranges keep their order, only the visitors whose bucket crosses a moved boundary change version. |
| `name` changes | Everyone is bucketed again: it is a new experiment. |
| `experiment` is removed | The bot's own version. This is the off switch. |
| A version is removed from `versions` | Not given it. Its conversations continue on the bot's own instructions and are still reported under the removed name, since that is what they started with; the server warns once per name. |

## Read the numbers

Every report and admin record carries `version`:

- `onUsage`, `onTranscript`, `onHandoff` and `onLead` report the conversation's version, and `onFeedback` the version that wrote the rated answer ([Observability](observability.md#costs-and-ratings-per-prompt-version)).
- The admin store keeps the version on each turn, rating, transcript and handoff or lead count, and its daily rows are per version. `AdminRange.version` filters the daily rows, the conversations and the ratings, for one `bot`. A conversation's version is the one of its first turn, and the console's review shows it. The dashboard's version filter and per-version table come in a later 0.8 step.

askdare shows numbers, not verdicts: no p-values or "winner" badges. Ratings are sparse and come from visitors who chose to rate, so read them with care:

- **Look at every rate next to its n**, the number of conversations or rated answers behind it.
- **Compare over a range that starts after the split last changed.**
- **Wait for a few hundred conversations per version** before reading anything into a difference.
- **Check the difference.** A difference between two rates p₁ and p₂, over n₁ and n₂, is worth acting on when it is larger than 2·√(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂).

For example, `v1` has 600 rated answers with 12 % 👎, and `shorter` 150 with 20 % 👎. The bound is 2·√(0.12·0.88/600 + 0.20·0.80/150) = 2·√(0.000176 + 0.001067) ≈ 0.071, or 7.1 points. The difference is 8 points, so `shorter` does get more 👎. With 100 rated answers for `shorter`, the bound would be 8.4 points, and the same 8 points could be chance.

## Promote a version

When a version wins, make it the bot's own: move its text to `instructions` and its name to `version`, and remove the experiment and the old version.

```ts
export const support = defineBot({
  id: 'support',
  model: process.env.ASKDARE_MODEL!,
  instructions: supportShorter,
  version: 'shorter',
});
```

Conversations started on `v1` continue on the bot's own instructions, now `shorter`'s, and are still reported as `v1` (the table above). To leave them on `v1`'s text until they end, keep `v1` in `versions` with a share of 0, or out of the split, for a while.

## Limits of 0.8

- A version is instructions only. A version with its own model may come in 0.9.
- The page can't force a version: use the playground, or eval.
- `@boldare/askdare-otel` doesn't add the version to its spans.
