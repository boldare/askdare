# Command line

askdare comes with a small command-line tool. Run it with `npx` in the folder of your Next.js app:

```bash
npx @boldare/askdare <command> [options]
```

| Command | What it does |
| --- | --- |
| [`init`](#init) | Adds askdare to the app: a bot config, the route, `.env.local` and the chat script. |
| [`doctor`](#doctor) | Checks the project, its environment and the running app. |
| [`eval`](#eval) | Runs the app's test cases against the running app and compares them with the committed baseline. |
| [`kb sync <folder>`](#kb-sync) | Makes an OpenAI vector store, or your own knowledge index in Postgres, mirror a folder of documents. |
| [`add ui`](#add-ui) | Copies the chat's default look into the app as your own React components. |
| [`migrate conversations`](#migrate-conversations) | Copies conversations from OpenAI's Conversations API into your own Postgres store, and on request deletes the originals at OpenAI. |
| [`-v`, `--version`](#version-and-help) | Prints the installed version. |
| [`-h`, `--help`](#version-and-help) | Prints the usage. |

The commands and their options are public API ([ADR-0006](adr/0006-support-matrix-and-versioning.md)). Their printed output is not, and may change in any release.

## init

Adds askdare to the Next.js app in the current folder. It never overwrites a file, so it's safe to run again.

```bash
npx @boldare/askdare init
npx @boldare/askdare init --bot sales --model <model>
```

| Option | Default | What it does |
| --- | --- | --- |
| `--bot <id>` | `support` | The bot's ID: 1 to 48 lowercase letters, digits or dashes, starting with a letter or digit. It goes into `askdare.config.ts` and the script tag. |
| `--model <id>` | none | The OpenAI model to put into `.env.local` as `ASKDARE_MODEL`. Without it, `ASKDARE_MODEL` stays empty for you to fill in. It never replaces a value that's already there. |
| `-h`, `--help` | | Prints the usage. |

The folder needs a `package.json` with `next` among its dependencies, and an `app/` or `src/app/` folder.

### What it writes

| File | What `init` does | When it leaves the file alone |
| --- | --- | --- |
| `askdare.config.ts` | Creates one bot: the ID, `model: process.env.ASKDARE_MODEL ?? ''`, short instructions and a greeting (replaced by `ASKDARE_INSTRUCTIONS` and `ASKDARE_GREETING` when they are set), `security.allowedOrigins` from `ASKDARE_ALLOWED_ORIGINS` (comma-separated, empty by default), `locale: 'auto'` and the `aura` theme. It is `askdare.config.js` when the project has no `tsconfig.json`. | An `askdare.config` file already exists (`.ts`, `.tsx`, `.js`, `.jsx` or `.mjs`). |
| `app/api/chat/[...path]/route.ts` | Creates the catch-all route: `export const maxDuration = 300;` and `createChatHandler({ bots })`. Under `src/app/` if that's where your app is. | A route file is already there. |
| `.gitignore` | Appends `.env*.local`, so secrets never land in git. | Git already ignores `.env.local` and `.env.production.local`. |
| `.env.local` | Appends, under `# askdare`, each with a comment: `OPENAI_API_KEY` (empty), `CHAT_SECRET` (32 random bytes, base64url) and `ASKDARE_MODEL` (the `--model` value, or empty). A new file is readable only by you. | Skips each variable that `.env.local` or `.env` already defines. It never changes existing lines. |
| Root layout, such as `app/layout.tsx` | Adds `import Script from 'next/script';` and, before `</body>`, `<Script src="/api/chat/widget.js?bot=support" strategy="afterInteractive" />` with your bot ID. | The layout already loads `/api/chat/widget.js`. With no layout, or more than one `</body>`, it prints the two lines for you to add by hand. |
| `AGENTS.md` | Appends a short block that tells AI coding agents to read `node_modules/@boldare/askdare/llms.txt` before changing the chat, and to run `doctor` afterwards. Creates the file if needed. | The block is already there. |

Each line of the output starts with `+` for something added or `=` for something kept. Then `init` lists what is left to do:

```text
askdare init

  + askdare.config.ts
  + app/api/chat/[...path]/route.ts
  + .env.local: OPENAI_API_KEY, CHAT_SECRET (generated), ASKDARE_MODEL
  + app/layout.tsx: the chat script
  + AGENTS.md: where AI coding agents find the askdare docs

Next:
  1. In .env.local, set OPENAI_API_KEY, ASKDARE_MODEL.
  2. Start the app (npm run dev), then check it: npx @boldare/askdare doctor
  3. To embed the chat on another site, add it to ASKDARE_ALLOWED_ORIGINS in .env.local (comma-separated) and paste:
       <script src="https://<your app>/api/chat/widget.js?bot=support" async></script>
```

The list also tells you to install `@boldare/askdare` and `zod` if they're missing, and to upgrade `zod` when it's older than 4. It uses your package manager, which it detects from the lockfile.

## doctor

Checks the project, its environment and the running app, and says what to do about each problem. Start the app first, then run `doctor` in a second terminal:

```bash
npx @boldare/askdare doctor
npx @boldare/askdare doctor --origin https://www.example.com
npx @boldare/askdare doctor --url https://app.example.com --env-file .env.production.local
```

| Option | Default | What it does |
| --- | --- | --- |
| `--url <url>` | `http://localhost:3000` | Where the app runs. It must use `https`; plain `http` only for `localhost`, `127.0.0.1`, `[::1]` and `*.localhost`. |
| `--base-path <path>` | `/api/chat` | The path of the askdare route, if you mounted it elsewhere (`basePath` in `createChatHandler`). |
| `--env-file <path>` | `.env.development.local`, `.env.local`, `.env.development` and `.env` | Where to read `CHAT_SECRET` and the other variables. |
| `--origin <url>` | none | A site that should embed the chat. `doctor` checks it against each bot's `security.allowedOrigins`. Only the origin of the URL counts. |
| `-h`, `--help` | | Prints the usage. |

Without `--env-file`, `doctor` reads the environment the way `next dev` does: variables in your shell win, then the files in the order above. With `--env-file`, it reads only that file, and the file wins over your shell.

### What it checks

**Project**

- Node 22 or later.
- At least Next.js 16, React 19 and zod 4.1, and `@boldare/askdare`, as installed in `node_modules`.
- The route file, `app/api/chat/[...path]/route.ts` (it follows `--base-path`): it calls `createChatHandler` or exports the handlers of a module that does, such as `lib/chat.ts`, doesn't use the Edge runtime, and has a literal `maxDuration`. A missing `maxDuration` is a warning.
- A `middleware.ts`: a warning to rename it to `proxy.ts`.

**Environment**

- `OPENAI_API_KEY` is set, for an app on your machine. With `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` in its place, this is a warning: the live checks test the key the app uses.
- `CHAT_SECRET` is set and strong: at least 32 characters, with at least 12 different ones. The same goes for each secret in `CHAT_SECRET_PREVIOUS`.
- `IDENTITY_SECRET`, when set, is strong and differs from `CHAT_SECRET`.
- `ASKDARE_MODEL` is set and not empty, for an app on your machine, when `askdare.config` mentions it or the variable exists. Without a model the app fails to start, so set it in every environment of your host too.
- Every env file it read that holds `CHAT_SECRET` or a provider's key is ignored by git.

**The running app**

`doctor` asks the app at `--url` to test its own setup. The request carries a 2-minute token signed with `CHAT_SECRET`, so only someone who knows the app's secret can run it. Without `CHAT_SECRET`, the live checks are skipped with a warning.

- The app is reachable, in development or production. In production, `doctor` warns when the state gallery is on, and when rate limits are kept in memory per instance.
- In production, it warns about every other store kept in memory, per instance: the turn log, so resuming an answer works only on the instance that streamed it, and `memoryConversations()`, `memoryFiles()` and `memoryAdminStore()`, which a deploy or restart empties. Each warning names the shared store to use instead ([Deployment](deployment.md#what-stays-in-one-instance)).
- It reports when the route redirects (often `proxy.ts`), when there is no askdare route, when the app's `CHAT_SECRET` differs from yours, when the app is switched off with `ASKDARE_DISABLED` or has no `CHAT_SECRET`, and when there were too many runs.

**Each bot**, with the provider, key and model the running app gives it:

| Check | Passes when | The key permission it names when it fails |
| --- | --- | --- |
| Model | The bot's model is available to the OpenAI project. A key that may not look up models gives a warning instead. So does a model OpenAI has announced a shutdown for: the warning gives the date from the OpenAI API and links to the [deprecations page](https://developers.openai.com/api/docs/deprecations), which names the replacement. | List models: Read |
| Responses | The key can create a 16-token response with the bot's model. | Responses API: Write |
| Conversations | Only with `openaiConversations()`, the default: the key can create and delete a conversation. | Write access to conversations |
| Knowledge base | Only with `knowledge.vectorStoreId`: the vector store exists in the project and hasn't expired. A store without searchable documents, or with documents still indexing or failed, gives a warning. | Vector Stores: Read |
| Knowledge index | Only with `knowledge.index`: the index's own checks, such as `pgvectorIndex`'s: the database answers, pgvector and the schema are there, the index was synced, and with the bot's embedder. | |
| Instructions | Every [prompt version](prompt-versions.md)'s instructions resolve for an anonymous visitor in the bot's language: a function that throws, or returns nothing, fails here. On a provider that checks that a conversation is append-only, such as Claude, `doctor` reads them twice, at least a second apart, and warns when they changed. A version that fails on only one of the two reads fails. A bot with named versions or an experiment also gets a line listing them and their shares. | |
| Conversation store | Only with a store that checks itself, such as `postgresConversations()`: the database answers and its schema is current. | |
| Handoff | Only with `handoff` and an `onHandoff` that checks itself: `hubspotHandoff()` (HubSpot takes the key, and the ticket property exists with unique values) and `zendeskHandoff()` (Zendesk gives the client a token). No ticket is created. | |
| Voice input | Only with `voice`: the transcription model is available, and the key can transcribe one second of silence. A transcription model with an announced shutdown gives a warning with the date, like the bot's model. With `services.transcription`, the service's key is checked, never the bot's, after a line that says the bot's recordings go to OpenAI. | Model capabilities: Request |
| Moderation | Only with `services.moderation`, for a bot with `moderation`: a line that says where the bot's messages or answers go, then one free moderation request with the bot's moderation model and the service's key. | |
| Fallback model | Only with `fallback`, for a bot it names a [fallback model](providers.md#a-fallback-model) for: a line that says where the bot's conversation goes when its model fails for a while, then the fallback provider's own checks with the fallback's model and key, as for the bot's own model. A function that fails, or a fallback the bot can't run on, fails here. A bot without one gets no line. | |
| Attachments | Only with `attachments`: the key can upload and delete a small file. | Files: Write |
| Headers | `widget.js?bot=<id>` answers with JavaScript, and the chat page answers without a redirect, without `X-Frame-Options` and with exactly one `frame-ancestors`. It lists the sites that may embed the chat, and warns when something sets cookies. | |
| `--origin` | The site is the app itself or is in the bot's `security.allowedOrigins`. | |
| Your own page | Only with `embedPath`: the chat page redirects to it, and the page answers without a redirect (a login or a `proxy.ts` rewrite), renders `EmbedRoot`, has exactly one `frame-ancestors` that lists the app and every allowed origin and nothing more, and keeps the microphone off for a bot without voice input. The fixes name `embedPageHeaders`. | |
| Timeout | The route's `maxDuration` is at least the bot's `limits.turnTimeoutMs` plus 15 seconds. Otherwise it's a warning. | |
| AI notice | A bot with `widget.disclosure: false` gets an information line, neither a warning nor a problem: fine when your page already tells visitors they are talking to an AI ([Compliance](compliance.md#1-telling-visitors-they-talk-to-an-ai)). | |
| Transparency | A bot with `transparency.marking: false` or `transparency.selfDisclosure: false` gets an information line for each ([Configuration](configuration.md#transparency)). OpenAI's text watermarking isn't checked: an API key can't read that setting. | |

`doctor` also says when OpenAI rejects the key, or when the project is out of credit. Each run makes a few small OpenAI requests per bot, and everything it creates is deleted straight away. The app accepts one run at a time, and at most 3 a minute.

### Output

`✓` is fine, `i` is information, `!` is a warning and `✗` is a problem. A line starting with `→` says what to do:

```text
askdare doctor

Project
  ✓ Node 24.11.0
  ✓ next 16.0.1, react 19.2.0, zod 4.1.12, @boldare/askdare 0.1.0
  ✓ app/api/chat/[...path]/route.ts (maxDuration 300 s)

Environment (.env.local)
  ✓ OPENAI_API_KEY is set.
  ✓ CHAT_SECRET is strong.

App at http://localhost:3000
  ✓ Reachable (development).

Bot "support"
  ✓ Model <model> is available.
  ✓ The key can create responses with <model>.
  ✓ The key can create and delete conversations.
  ✓ widget.js loads.
  ✗ https://www.example.com may not embed the chat: it isn't in the bot's security.allowedOrigins.
    → Add 'https://www.example.com' to security.allowedOrigins of bot "support" and deploy.
  ✓ Sites that may embed the chat: 'self'

1 problem, 0 warnings.
```

### A deployed app

Point `--url` at the deployed app, and give `doctor` that app's `CHAT_SECRET` through `--env-file`:

```bash
npx @boldare/askdare doctor --url https://app.example.com --env-file .env.production.local
```

For an app that isn't on your machine, `doctor` skips the local `OPENAI_API_KEY` and `ASKDARE_MODEL` checks: the live checks test the deployed app's own key and model. Keep the file out of git; `init` already ignores `.env*.local`. See [Deployment](deployment.md).

## eval

```bash
npx @boldare/askdare eval
```

Runs the test cases in `evals/*.eval.json` against your running app, one run per request to the app's eval endpoint, and compares the results with the baseline you committed. The app needs `createChatHandler({ eval: {} })`. The case format, the baseline and a CI setup are in [Testing answers](eval.md).

| Option | Default | What it does |
| --- | --- | --- |
| `--url <url>` | `http://localhost:3000` | Where the app runs. `https`, or plain `http` for `localhost` only. |
| `--base-path <path>` | `/api/chat` | Where the askdare route is mounted. |
| `--env-file <path>` | `.env.local` and `.env`, then the shell | Where `CHAT_SECRET` is read from. It must be the secret of the app at `--url`. A file given here wins over the shell. |
| `--dir <folder>` | `evals` | Where the case files are, in subfolders too. |
| `--bot <id>` | every bot | Only that bot's cases. Repeatable. |
| `--case <id>` | every case | Only that case; `pricing/*` for every ID that starts with `pricing/`. Repeatable. |
| `--tag <tag>` | every case | Only cases with that tag. Repeatable. |
| `--version <name>` | the bot's own version | Run the cases against that [prompt version](prompt-versions.md), or `all` for every version of each bot. Repeatable; versions are reported side by side, each against its own baseline. An unknown version stops the run before any case. See [Testing answers](eval.md#prompt-versions). |
| `--concurrency <n>` | `4` | Runs at once, 1 to 8. The app runs at most 8 eval requests per instance. |
| `--retries <n>` | `2` | Re-runs of a case that failed, until one passes, 0 to 5. |
| `--max-tokens <n>` | `1000000` | The run's budget in tokens. A run estimated above it is refused, and no new run starts once it is spent. Cases reused from the baseline cost nothing. |
| `--all` | | Run every case, also those whose baseline result would be reused because neither the case nor the app's fingerprint changed. See [Unchanged cases](eval.md#unchanged-cases). |
| `--baseline <file>` | `<dir>/baseline.json` | The baseline to compare with. Read when it exists. |
| `--update-baseline` | | Run each case whose case or fingerprint changed `--runs` times, without re-runs, and write the baseline. The other entries stay as they were. With `--all`, every case runs. Written only when the run finished without errors. |
| `--runs <n>` | `3` | Runs per case for `--update-baseline`, 1 to 10. |
| `--reporter <reporter>` | `pretty` | `pretty` (the terminal), `junit=<file>` or `json=<file>`. Repeatable; they combine, and `pretty` is printed only when it is given or no reporter is. |
| `--fail-on fail` | | Exit `1` on a case that fails every run, even when the baseline knows it fails. |
| `--answers` | | Print the bot's answers, and put them in the JSON report. For debugging on your machine only: an answer can hold data your tools read. |

`--url` takes the same care as for `doctor`: the eval token is signed with `CHAT_SECRET`, so it never travels over plain `http` beyond `localhost`.

## kb sync

Makes an OpenAI vector store, or your own knowledge index in Postgres, mirror a folder of documents, for the bot's knowledge base. Re-running without changes does nothing.

```bash
npx @boldare/askdare kb sync knowledge
npx @boldare/askdare kb sync knowledge --dry-run
npx @boldare/askdare kb sync knowledge --store vs_… --env-file .env.production.local
npx @boldare/askdare kb sync knowledge --index support
```

| Option | Default | What it does |
| --- | --- | --- |
| `<folder>` | | The folder to mirror. Exactly one. |
| `--store <vs_…>` | `KB_VECTOR_STORE_ID` | The vector store to sync. Without either, `kb sync` creates a store, except with `--dry-run`. |
| `--name <name>` | `askdare knowledge` | The name of a newly created store. |
| `--index <id>` | | Syncs your own index with this ID instead of a vector store. See [To your own index](#to-your-own-index). |
| `--embedding-model <model>` | `ASKDARE_EMBEDDING_MODEL` | With `--index`: the OpenAI embedding model. Required; there is no default model. |
| `--dimensions <n>` | `ASKDARE_EMBEDDING_DIMENSIONS` | With `--index`: the size of the vectors. Required. |
| `--env-file <path>` | `.env.local` and `.env` in the current folder, when present | Loads environment variables from this file. Variables in your shell win. |
| `--dry-run` | off | Shows what would change, without changing anything. |
| `-h`, `--help` | | Prints the usage of `kb sync`. |

It needs `OPENAI_API_KEY`. A store ID must look like `vs_…`.

What it changes in the store:

- Uploads new and edited files.
- Updates the title or URL of a file whose content didn't change.
- Deletes files that are no longer in the folder, and the old copy of each edited file, from the store and from the OpenAI project.
- Leaves files it didn't upload alone.

It reads `.md`, `.mdx`, `.txt`, `.pdf`, `.docx`, `.pptx`, `.html`, `.htm` and `.json`, and skips hidden files and `node_modules`. When it creates a store, it prints the line to add to your environment, `KB_VECTOR_STORE_ID=vs_…`. Titles, URLs and costs are in [Knowledge base](knowledge-base.md).

```text
Loaded .env.local.
+ pricing.md
+ guides/handbook.pdf
- old-plans.md
Synced: 2 added, 0 retagged, 1 removed, 12 unchanged.
```

A file that fails to upload is listed as `Failed: <path> (<reason>)`, and the rest of the sync goes on.

### To your own index

With `--index <id>`, `kb sync` keeps the documents, their chunks and their embeddings in your own Postgres, with `pgvectorIndex` from `@boldare/askdare-postgres`, instead of in an OpenAI vector store. One database holds many indexes; use the bot's ID as the index ID.

```bash
npm install @boldare/askdare-postgres
npx askdare-postgres migrate
npx @boldare/askdare kb sync knowledge --index support --embedding-model <model> --dimensions 1536
```

Run `askdare-postgres migrate` first, and run the first sync of an index as the database user that ran it: that sync creates the index's vector index on tables that user owns. Two syncs of one index at the same time run one after the other.

It needs `OPENAI_API_KEY` for the embeddings and `DATABASE_URL` for the database, from the environment or the same env files. The model and the size must be the ones the bot's `openaiEmbedder` uses; setting `ASKDARE_EMBEDDING_MODEL` and `ASKDARE_EMBEDDING_DIMENSIONS` once keeps the two in step. `--store` and `--name` don't go with `--index`.

- It reads `.md`, `.markdown`, `.mdx`, `.txt`, `.html` and `.htm`. Other files, PDFs and `.json` included, are skipped with a warning; the vector store still takes them.
- Each document is split into chunks of about 350 tokens, within one section. Only chunks the index doesn't have yet are embedded: an unchanged file is skipped, an edited file re-embeds only its changed chunks, and a renamed file re-embeds nothing when its title comes from front matter or `askdare.kb.json`. A title taken from the file name changes with it, and the title is part of every chunk.
- Another embedding model or size makes the next sync embed everything again.
- Each document is written in one transaction, so a search never sees half of it.
- `--dry-run` reads and chunks the folder and lists what it would sync. It needs no key, database or add-on, and changes nothing.

```text
Loaded .env.local.
Synced to the index "support": 1 added, 1 changed, 0 removed, 10 unchanged.
Embedded 3 chunks (812 tokens), reused 2 chunks.
  + pricing.md
  ~ guides/billing.md
Warning: skipped 1 file the index can't read (it reads .md, .markdown, .mdx, .txt, .html and .htm): guides/handbook.pdf
```

## add ui

```bash
npx @boldare/askdare add ui
npx @boldare/askdare add ui --dir app/_chat
```

Copies the source of the chat's default look into your app, for the chat inside a page ([React](react.md)). Use it when configuration, CSS and the slots of `DefaultChat` aren't enough and you want to change the components themselves. The files are yours from then on: later versions of askdare don't touch them, so take changes to the look from the changelog by hand.

| Option | Default | Meaning |
| --- | --- | --- |
| `--dir <folder>` | `components/askdare`, or `src/components/askdare` when the app keeps its code in `src/` | Where to put the files, inside the app. |

### What it writes

About a dozen files in one folder: the components (`chat.tsx` with `DefaultChat`, `panel.tsx`, `header.tsx`, `welcome.tsx`, `message.tsx`, `feedback.tsx`, `footer.tsx`, `confirm.tsx`, `dismiss.ts`, `avatar.tsx`, `icons.tsx`, `context.ts`), their stylesheet `askdare.css`, and `index.ts`. Each starts with the version it was copied from.

- The components import only `@boldare/askdare/react` and each other. Streaming, limits and security stay in the library.
- `chat.tsx` imports `askdare.css`, so your bundler ships the stylesheet. The theme's tokens and fonts still come from the chat route.
- **It never overwrites.** If one of the files is already in the folder, nothing is written and the command exits with `1`.

Then change one import where you render the chat:

```diff
- import { DefaultChat } from '@boldare/askdare/react';
+ import { DefaultChat } from '@/components/askdare';
```

## migrate conversations

```bash
npx @boldare/askdare migrate conversations --from-admin-store --dry-run
npx @boldare/askdare migrate conversations --ids conversations.txt
npx @boldare/askdare migrate conversations --delete-source
```

Copies conversations from OpenAI's Conversations API, the default store, into `postgresConversations()` from `@boldare/askdare-postgres` ([ADR-0051](adr/0051-migrate-conversations.md)). A copy keeps its `conv_…` ID, its bot, its owner and its items, so resume and rating handles issued before the move keep working. Each conversation is copied whole or not at all, and one already there is left as it is: run the same command again to resume. Run one at a time: an import that finds its original gone deletes its copy, so it must not race another run's `--delete-source`. [Own your data](own-your-data.md#bring-existing-conversations-along) explains the move, and `importOnReturn` copies the conversations visitors come back to.

OpenAI's API can't list conversations, so the command copies those whose IDs you have. Conversations nobody has the ID of stay at OpenAI.

`askdare migrate` alone prints the usage. The Postgres schema is created by `npx askdare-postgres migrate`, which must have run first: the command checks the store and stops before any import when its schema is behind.

| Option | Default | What it does |
| --- | --- | --- |
| `--from-admin-store` | | Copies the conversations the [admin store](admin.md) in `DATABASE_URL` lists, started in the last 400 days. Only `conv_…` IDs: the others were created by an item store. |
| `--ids <file\|->` | | Copies the IDs in a file, one per line, or from standard input with `-`. Blank lines and repeated IDs are skipped. A line that isn't a conversation ID stops the command, named by its number. |
| `--dry-run` | off | Reads OpenAI and the store and reports what would happen. Writes and deletes nothing. |
| `--report <file>` | none | Writes one JSON line per outcome: `{"id","outcome","leftOut"?,"error"?}`. A conversation that is copied and whose original `--delete-source` then looks at has two. |
| `--concurrency <n>` | `4` | Conversations read at a time, 1 to 16. |
| `--idle-since <from>` | `activity` | What retention counts from. `activity`: the last activity the admin store knows, else the time of the copy. `created`: when the conversation started, for operators who must never keep one longer than their retention. |
| `--index <id>` | none | Your own knowledge index, so copied answers keep the links of their sources. Without it, they keep their titles. It only looks passages up, and embeds nothing. |
| `--delete-source` | off | Then deletes, at OpenAI, each original whose copy is complete. Alone, it goes through every conversation copied so far, those copied on return included. An original whose copy changed in the last 5 minutes waits for a later run, unless this run made the copy. |
| `--yes` | off | Deletes without asking. Needed with `--delete-source` when nobody can answer: without a terminal, and with `--ids -`. |
| `--env-file <path>` | `.env.development.local`, `.env.local`, `.env.development` and `.env` | Where to read the variables. |
| `-h`, `--help` | | Prints the usage. |

Exactly one of `--from-admin-store` and `--ids` is needed, unless `--delete-source` is given alone. No option takes a key.

| Variable | What it is |
| --- | --- |
| `ASKDARE_SOURCE_OPENAI_API_KEY` | The key of the OpenAI project the conversations are in. |
| `ASKDARE_SOURCE_OPENAI_BASE_URL` | That project's address. Default `https://api.openai.com/v1`. Only with `ASKDARE_SOURCE_OPENAI_API_KEY`. |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Read as the pair instead when `ASKDARE_SOURCE_OPENAI_API_KEY` isn't set. The two pairs are never mixed, so one project's key never goes to the other's address. |
| `DATABASE_URL` | The Postgres to copy into, with the conversations schema at version 3 or later. |

Each conversation gets one outcome: `imported`, `already_there`, `not_found`, `not_askdare` (the project holds it, but askdare didn't create it), `refused` (it has a compaction item, which askdare can't copy faithfully) or `failed`, with the error's code. `--delete-source` gives each original an outcome of its own: `deleted`, `incomplete`, `recent`, `not_found` when it is already gone, `not_askdare` when it lost askdare's metadata since the copy, `refused` or `failed`. A dry run reports `would_import` and `would_delete` instead. Once a copy is stored, the command asks OpenAI whether the original is still there: a conversation deleted meanwhile, as by a visitor, has its copy deleted and is reported as `not_found`. When OpenAI doesn't answer that question, the copy stays. Items askdare can't copy, such as types it never writes, are left out and counted. Reasoning is left out without being counted. A conversation that fails with a rate limit, an OpenAI error or a timeout is tried up to 3 more times, after the wait OpenAI asks for, else 1, 2 and 4 seconds. The output and the report hold IDs, outcomes, counts and error codes: never message text, owners, keys or error messages.

```text
Imported: 120, already there: 4, not found: 2, not askdare's: 0, refused: 0, failed: 0. Items left out: 3.
124 copies may still have an original at OpenAI. The move isn’t finished until --delete-source deletes them.
```

**`--delete-source`** exports each original again and deletes it only when every item of that export is in the copy. Otherwise the original stays and is reported as `incomplete`, as when a turn was written at OpenAI after the copy. It also leaves an original whose copy changed in the last 5 minutes, reported as `recent`, unless this run made that copy: `importOnReturn` asks for the original once it has stored a copy, and deletes the copy when the original is gone. The 5 minutes are the wrapper's 1-minute import deadline plus 4 minutes for clocks, so they assume the app's servers and the machine that runs the command are at most about 4 minutes apart. Run the command again later for the recent ones. It deletes the conversation, never files or single items. Unless `--yes` is given, it asks once before the first delete:

```text
Delete 2 conversations at OpenAI whose copy is complete? OpenAI keeps their messages: they stay readable by their ID to anyone with a key of that project, and askdare can't erase them. [y/N]
```

Then it reports what it deleted:

```text
2 conversations deleted at OpenAI. Their messages stay readable there by their ID.
```

**A deleted conversation's messages stay at OpenAI.** The conversation can no longer be opened or listed, but anyone with a key of that project and a message's ID can still read the message, and askdare can't erase it ([What deleting does at OpenAI](privacy.md#what-deleting-does-at-openai)).

## Version and help

```bash
npx @boldare/askdare --version
npx @boldare/askdare --help
```

- `-v` or `--version` prints the installed version of `@boldare/askdare`. After `eval`, `--version` names a prompt version instead.
- `-h`, `--help` or no command prints the usage of every command. `init --help` and `doctor --help` print the same text. `eval --help`, `kb sync --help` and `migrate conversations --help` print the usage of their command.

## Exit codes

| Command | `0` | `1` |
| --- | --- | --- |
| `init` | Done. | The folder isn't a Next.js app with the App Router, or the bot ID is invalid. |
| `doctor` | No problems. Warnings don't count. | At least one `✗` problem. |
| `kb sync` | Done, or nothing to do. | At least one file failed to upload. |
| `add ui` | Done. | The folder isn't a Next.js app with React, `--dir` is outside it, or a file is already there. |
| `eval` | Nothing regressed and no forbidden string was said. See below. | See below. |
| `migrate conversations` | No conversation failed. Refused, incomplete, recent and other apps' ones are reported, and don't count. | A conversation failed, or the run couldn't finish: no key, no `DATABASE_URL`, no `@boldare/askdare-postgres`, a schema that is behind, or Ctrl-C, after reporting what finished. |
| All | | An unknown command or option, or a missing or invalid value, such as a `--url` without `https`, no `OPENAI_API_KEY` for `kb sync`, or `kb sync --index` without `@boldare/askdare-postgres` installed. The usage is printed with the error. Any other error is printed as `askdare: <message>`. |

`doctor` exits with `1` while there is a problem, so you can run it in CI after a deploy.

`eval` has three exit codes, so a CI job can gate on it ([ADR-0035](adr/0035-eval.md), decision 4):

| Code | When |
| --- | --- |
| `0` | No case regressed and no `notSay` check failed. |
| `1` | A case regressed: it passed every baseline run and failed every run now. Or a `notSay` check failed in any run: a forbidden string is never noise. Without a baseline, any case that failed every run; with `--fail-on fail`, that too even with a baseline. A case reused from the baseline counts as its baseline did: a `notSay` that failed there, or with `--fail-on fail` a failure in every baseline run. Graded checks count toward none of these in 0.8. |
| `2` | The run couldn't run or finish: an invalid or draft case file, an unreadable baseline, a wrong option, no `CHAT_SECRET`, the app unreachable, without the eval endpoint or rejecting the token, a bot or `--version` the app doesn't have, a case the app refused, the budget refused or spent, the bot's daily budget used up, OpenAI failing (out of credit or quota), or a case OpenAI's Flex tier had no capacity for (`eval.serviceTier`; reported as not run while the others go on). The results so far are still reported. |
