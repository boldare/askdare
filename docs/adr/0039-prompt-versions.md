# ADR-0039: Prompt versions and A/B tests in `defineBot`

- **Status:** Proposed
- **Date:** 2026-11-29
- **Extends:** [ADR-0012](0012-server-hooks-and-telemetry.md) (`onUsage` and the other reports gain a `version`) and [ADR-0032](0032-admin-store.md) (the admin records, daily rows and the dashboard gain one, with a Postgres migration and new Upstash keys). Both stay accepted.
- **Lines up with:** ADR-0035 (`askdare eval`), drafted at the same time. What this ADR assumes about it is under "What this assumes about `askdare eval`".

## Context

A team that changes a bot's instructions today can't tell what the change did. The reports and the admin store say which bot and model answered, not which instructions, so a rewrite shows up only as a shift in the dashboard's daily lines, mixed with whatever else changed that week. Comparing two wordings on live traffic means two bots with two IDs and two embed snippets, and the site splitting visitors itself.

Three things are needed:
- **Names:** a bot carries more than one version of its instructions, each with a name that reports, records and `askdare eval` (ADR-0035) share.
- **A split:** the owner sends a share of new conversations to each version, and a conversation keeps its version for its whole life, so no visitor sees the bot change its manner halfway through.
- **Results:** `onUsage`, the admin store and the dashboard say which version answered, so cost, ratings, unanswered questions and handoffs can be compared per version.

The constraints come from earlier decisions:
- **The client never chooses instructions** ([ADR-0004](0004-threat-model.md)). A visitor can't pick a version, not even for testing.
- **No cookies and no raw IDs.** The stable thing askdare knows about a visitor is the pseudonym `onUsage` reports: an HMAC of the visitor ID, or of the user ID when someone is signed in ([ADR-0009](0009-visitor-identity.md), ADR-0012).
- **Conversations live in a store the app chooses** ([ADR-0024](0024-conversation-store.md)), OpenAI's by default, whose metadata we don't own. Adding a field to every store is a port change for Postgres, memory and OpenAI alike.
- **Admin queries are fixed and answered from counters kept at write time,** so Upstash can serve them (ADR-0032, decision 2). Every new dimension is a schema change and new keys.
- **No model IDs in the library,** and ADR-0036 (model settings) changes `defineBot`'s model options in the same release. `bot/define-bot.ts` is a hot file: model settings, then prompt versions, then tool presets.

## Decision

### 1. A version is a named set of instructions; nothing else in 0.8

```ts
export const support = defineBot({
  id: 'support',
  model: 'gpt-…',
  instructions: supportV1,          // the bot's own version
  version: 'v1',                    // optional name for it; default 'default'
  versions: {
    shorter: { instructions: supportShorter },  // string or (context) => string, as `instructions`
  },
  experiment: { name: 'shorter-answers', split: { v1: 80, shorter: 20 } },
});
```

- **`versions`** maps a name to `{ instructions }`, with the same type as the top-level `instructions`: a string or a function of `BotContext`. A version replaces the instructions only. The model, tools, knowledge, limits, forms, handoff and widget are the bot's and are the same for every version.
- **`version`** names the bot's own instructions, `'default'` when absent. It's useful without any experiment: bump it when you edit the instructions, and the dashboard shows when the new text took over and how it compares with the weeks before.
- **Names** match `^[a-z][a-z0-9-]{0,31}$`. They start with a letter, so JavaScript keeps the object's order (integer-like keys would be sorted first), and they are safe in a CLI flag, a Postgres column and an Upstash key. A name is unique within the bot: `version` and the keys of `versions` must all differ. At most 10 versions per bot.
- **A version without traffic** is still useful. With no `experiment`, or a share of 0, it answers nobody, but `askdare eval --version shorter` and the console's playground can run it. The intended flow is to draft a version, run eval on it, give it 10 % of new conversations, then promote it.
- **A name stands for its text.** askdare can't tell when a version's text changed under the same name (a function's output can't be fingerprinted), so the docs give one rule: change the text, change the name. Promoting a version means moving its text to `instructions` and its name to `version`.
- **Validation** is in `defineBot`'s schema, so a bad split fails at startup, not mid-conversation: names, uniqueness, the split's keys naming existing versions, and integer shares from 0 to 100 that add up to 100.

Scope is open question 1: the shape is an object so that `model` (with ADR-0036's settings) can be added later without a breaking change.

### 2. Assignment: by visitor, sealed into the conversation

- **When:** once, when a turn creates a conversation. Every later turn uses the version that conversation got.
- **Which:** without an `experiment`, the bot's own version. With one, a bucket from 0 to 99: the first four bytes of SHA-256 over `bot`, `experiment.name` and the visitor's pseudonym (the value `onUsage` reports), as an unsigned integer modulo 100. The split's shares become ranges in the split's order (`v1` 0–79, `shorter` 80–99), and the bucket falls in one of them.
- **By visitor, not by conversation:** the same visitor lands in the same version in each new conversation, and a signed-in user does on every device, since their pseudonym is the HMAC of their user ID. A visitor who clears the widget's storage gets a new visitor ID and may land elsewhere. That is accepted: every version is one the owner wrote.
- **Sealed:** the version's name goes into the conversation's resume grant (ADR-0004's encrypted tokens, in `security/tokens.ts`), and into the grants minted inside the conversation: the feedback and form grants. A handoff request names its conversation through the resume grant, so it has the version too. The server reads it from there on each request. The client holds an opaque token, so it can't pick a version and can't see which one it got. The protocol doesn't change: the tokens' contents are internal. Re-issuing the handle when a visitor signs in (ADR-0009, "adopts it") carries the version over.
- **No conversation store change.** The version isn't written to the `ConversationStore`. A handle sealed before 0.8 has none and reads as the bot's own version.

**When versions change mid-experiment:**

| Change | New conversations | Existing conversations |
|---|---|---|
| Shares change | Follow the new shares. With ranges in a fixed order, only the visitors whose bucket crosses a moved boundary change version. | Keep their version. |
| Experiment renamed | Everyone is re-bucketed: it is a new experiment. | Keep their version. |
| `experiment` removed | The bot's own version. This is the off switch, and it takes a deploy. | Keep their version, while it still exists. |
| A version removed from `versions` | Not assigned. | Continue on the bot's own version, and report that name: records say what answered. The server warns once per name and process, naming the version (not personal data). |
| A version's text edited under the same name | Not detectable. | The docs rule in decision 1 applies. |

### 3. Recording: a `version` everywhere a turn is reported

Every record carries the version that answered, always, `'default'` included, so filters and groupings never need a "no version" case.

**Reports (ADR-0012, ADR-0016, ADR-0030, ADR-0031):**
- `ChatUsageReport.version: string`;
- `ChatTranscriptReport.version`;
- `ChatFeedbackReport.version`, from the feedback grant, so a rating counts for the version that wrote the answer;
- `ChatHandoffReport.version` and `ChatLeadReport.version`, from their grants.

**The admin store (ADR-0032, decision 2):**
- **Records core writes:** `AdminTurnRecord`, `AdminRatingRecord` and `AdminTranscriptRecord` get `version: string`, and so does `AdminCountEvent` (handoffs and leads), so handoffs per version need no conversation in the counter. Core always sets it.
- **Rows a store returns:** `AdminDayRow` is keyed by day, bot, version and model, and `AdminBotDayRow` by day, bot and version. `AdminConversationSummary` gets the version of the conversation's first turn. On returned rows `version` is optional, and a missing one reads as `'default'`, so a store written against 0.7 still type-checks and its old rows still show.
- **Queries:** `AdminRange.version?: string` filters `days`, `conversations` and `ratings`. A version filter needs a `bot`, since names are per bot. `adminStoreContract` checks the grouping, the filter and that a record without a version reads as `'default'`.

**Postgres (`@boldare/askdare-postgres`):** a second migration of the `admin` part, since released migrations are never edited. It adds `version text collate "C" not null default 'default'` to the turns, ratings, transcripts and conversations tables and to both day tables, whose primary keys become `(day, bot, version, model, source)` and `(day, bot, version, source)`. Existing rows become `'default'`, which is what answered them. The conversation list gets an index for `(bot, version, first_at)`.

**Upstash (`@boldare/askdare-upstash`):**
- **Daily rows:** a daily-row field's JSON key gains the version as a last element (`[kind, source, bot, model, version]`). Fields written before 0.8 have no last element and read as `'default'`, so no backfill.
- **Lists:** the conversation and rating indexes gain a per-version variant next to the per-bot one: `<p>i:<src>:<n>:<t|l|d>:<bk>:<vk>` and `<p>q:<src>:<n>:<all|up|down>:<bk>:<vk>`, with `<vk>` the version name. That is one more sorted-set write per index family per record. The lists filter by version from 0.8 on: conversations recorded earlier show up only without the filter. That is ADR-0032's "from this version on" note.
- **No key name holds anything but the owner's own labels,** as before.

`memoryAdminStore()` follows the same rules.

### 4. Results: a comparison table, with no statistics engine

The dashboard (`@boldare/askdare-admin`) gets:
- **A version filter** next to the bot filter, on every view: cost, ratings, conversations and the lists.
- **A "Versions" table** for one bot and the chosen range, one row per version, from `days`:
  - new conversations (the n);
  - turns and failed turns;
  - cost, and cost per conversation (priced by the app's `prices`, as now);
  - 👍 and 👎, with the share of 👎 among rated answers;
  - the share of turns counted as unanswered (ADR-0032's heuristic);
  - the handoff rate: handoffs in a final state other than `limited`, over new conversations;
  - leads per 100 conversations;
  - the first day in the range that version answered.

  Only `source: 'chat'`: playground turns are left out.

What it **deliberately doesn't** do in 0.8: p-values, confidence intervals, "winner" badges, stopping rules or automatic promotion. Ratings are sparse and come from visitors who chose to rate, the unanswered count is a heuristic, and handoff rates are daily ratios (ADR-0032, decision 5). A statistics engine on top of those numbers would look more certain than they are.

How a team reads significance is in the docs, not the dashboard:
- **Every rate sits next to its n.**
- **Compare over a range that starts after the split last changed.** The "first day" column shows when a version started answering.
- **Wait for a few hundred conversations per version** before reading anything into a difference.
- **Run a quick two-proportion check:** a difference between rates p₁ and p₂ is worth acting on when it is larger than 2·√(p₁(1−p₁)/n₁ + p₂(1−p₂)/n₂). The docs show it worked through on one example. Teams that need more export the table.
- **Before promoting a version, run `askdare eval`** on both versions, so a cheaper or better-rated version doesn't also cite worse.

### 5. Eval, the console and `doctor`

- **`askdare eval --version <name>`** runs the same cases against that version, chosen by the names of decision 1, with no assignment. It is a flag of the `eval` command. `askdare --version` as the first argument still prints the CLI's version (`cli/index.ts`). The rest of eval is ADR-0035's.
- **The console** shows each version's instructions and the split in the configuration view: `server/explain.ts` resolves every version, and the allowlist gains `version`, `versions` and `experiment`. The playground gets a version picker. That is the owner choosing, behind the console's sign-in (ADR-0032, decision 8), and playground turns are recorded with `source: 'console'` and that version. The review shows a conversation's version.
- **`doctor`** lists each bot's versions and split, and resolves every version's instructions with a sample context, so a function that throws for one version fails there and not on a visitor's first message.

### 6. Public surface

Added to [ADR-0006](0006-support-matrix-and-versioning.md) when the implementation lands, in a minor release with a changeset, with names final there:
- **`@boldare/askdare`:**
  - `version`, `versions` and `experiment` in `defineBot`, with their types;
  - `version` on the admin record and row types;
  - `AdminRange.version`.
- **`@boldare/askdare/next`:** `version` on `ChatUsageReport`, `ChatTranscriptReport`, `ChatFeedbackReport`, `ChatHandoffReport` and `ChatLeadReport`.
- **The add-ons:** the Postgres migration (run by the existing `migrate`), Upstash's keys, and the dashboard's filter and table.
- **The CLI:** `--version` on `askdare eval` (ADR-0035).

The OpenTelemetry add-on doesn't change in 0.8. The GenAI conventions have no attribute for this, and an `askdare.*` attribute can come when someone asks for it.

## What this assumes about `askdare eval` (ADR-0035)

ADR-0035 is drafted in parallel and had no text when this was written. This ADR assumes the following, and either ADR is amended if they turn out different:
1. **Eval runs a bot from the app's own `defineBot` module,** through the same gateway as the chat, so it sees `versions` as the handler does.
2. **`--version <name>` takes exactly the names of decision 1.** An unknown name stops the run before any model call, listing the bot's versions. Without the flag, eval runs the bot's own version: the one that answers when there is no experiment.
3. **More than one version per run** (`--version v1 --version shorter`, or `--version all`) runs each, and reports them side by side. Recommended, not required.
4. **Results and baselines are keyed by bot, version and case,** and reports name the version. A baseline recorded for `v1` isn't compared with a run of `shorter`.
5. **Eval turns never go through assignment** and are never recorded as `source: 'chat'`. Whether they're recorded at all is ADR-0035's decision; this ADR recommends not.

## Open questions, with a recommendation for each

1. **Scope: instructions only, or the model too?** A model split is the other common test (a cheaper model at the same quality), and the report's `model` would already show it. But a version with its own model needs ADR-0036's per-model settings and checks per version, `doctor` checks per version, and budgets that mix models. *Recommendation:* instructions only in 0.8. Add `model` (with its settings) to a version in 0.9, after ADR-0036 is built; the object shape keeps that additive. Tools stay out: they change what the client renders (forms, handoff, tool renderers).
2. **Naming the bot's own version: `version` with default `'default'`, or no name for it?** Without a name, records before and after an edit look the same, and filters need a "none" case. *Recommendation:* the optional `version`, default `'default'`, reported on every record.
3. **Where a conversation's version lives: in the sealed grants, or in the `ConversationStore`?** The store would let the console's review read it without records, but it changes the port for every store, and OpenAI's metadata isn't ours to rely on. *Recommendation:* the sealed grants. Turn records and summaries carry the version for the dashboard.
4. **Bucketing by visitor, or a fresh draw per conversation?** Per conversation splits traffic more evenly, but one visitor would meet different bots on different days, and per-visitor numbers would mix versions. *Recommendation:* by visitor pseudonym and experiment name, as in decision 2.
5. **A removed version's live conversations: the bot's own version, or re-assigned by the current split?** *Recommendation:* the bot's own version. A version is usually removed because it did badly, and the bot's own is the safe one. It is reported as such, so the data stays honest.
6. **Store the experiment's name on records?** It would let the dashboard group by experiment and not only by range. But it is another column and another key dimension for something that names, unique within a bot, already give. *Recommendation:* no. Docs ask for names unique within a bot over time (`shorter`, not `b`), and the "first day" column replaces the experiment's start.
7. **Confidence intervals in the dashboard?** A Wilson interval next to each rate is cheap to compute. *Recommendation:* not in 0.8 (decision 4). Revisit with the per-conversation metrics the ROADMAP lists under Later, which would make the rates per conversation rather than per day.
8. **A way for the page to force a version for QA** (`askdare('configure', { version })`)? *Recommendation:* no. It breaks ADR-0004's rule that the client never chooses instructions, and any script on the page could use it. QA uses the console's playground and `askdare eval --version`.

## Consequences

- **A team can compare wordings on real traffic, in one bot,** with no second embed snippet, and see per version what each costs, how it is rated, how often it misses and how often it hands off.
- **The same names work offline and online:** eval before a split, the dashboard during it.
- **Every report and record grows by one short string,** and two report types that sites already consume change additively.
- **The admin schema changes:** Postgres sites run `migrate` once. Upstash needs no migration, but list filters by version start at the upgrade.
- **The daily tables grow by the number of versions per bot,** at most 10, and in practice two or three during an experiment.
- **No protocol change:** the version rides inside tokens the client already treats as opaque.
- **The experiment is code,** so changing a split or stopping it takes a deploy. That is accepted for 0.8: the dashboard reads over days, not minutes.
- **The dashboard shows numbers, not verdicts.** Teams that act on a small difference can be wrong. The docs say how to check, and the table shows every n.
- **`bot/define-bot.ts` changes after ADR-0036's model settings,** as the ROADMAP orders, and the implementation task is written once this ADR is accepted.

## Alternatives considered

- **Two bots with two IDs, split by the site.** It works today, but the site has to split visitors itself, and each bot has its own limits and budgets. The dashboard would compare two bots that differ in more than wording.
- **Assignment in the browser** (the loader draws a version and sends it). The client would choose instructions, against ADR-0004.
- **A version passed by the site's backend in the identity JWT** (ADR-0009). Anonymous visitors would be left out, and splitting would become the site's job again.
- **Recomputing the bucket on every turn, with nothing sealed.** A share change, or the visitor signing in (which changes the pseudonym), would move a conversation to another version mid-way.
- **One instructions function that branches on a `context.version`.** It is fewer options, but there would be two ways to define a version. The console and `doctor` couldn't list versions without calling the function, and a version's model (open question 1) would have nowhere to go.
- **A content fingerprint as the version** (a hash of the resolved instructions). It is automatic for strings, impossible for functions, and gives names no one can type into `askdare eval --version`.
- **A statistics engine in the dashboard** (significance, sequential testing, automatic promotion). Over sparse, self-selected ratings and daily ratios it would look more certain than the data is. It is out of scope for a library dashboard in 0.8.
- **Feature-flag services** (LaunchDarkly, GrowthBook and others) as the source of the split. An instructions function can't consult one today: it is synchronous and sees only the locale and identity. Even if it could, the version wouldn't reach the reports or the admin store. A later `experiment.assign` hook could take an external assignment and keep the recording of decision 3.
