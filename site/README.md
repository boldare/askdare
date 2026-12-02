# askdare website

The demo, the state gallery and the docs (`/docs`), in one private Next.js app. It is the e2e target too; see `CLAUDE.md` here and in the repository root.

## Run it locally

From the repository root, with a key in `examples/starter/.env` or `site/.env.local`:

```bash
pnpm install
pnpm --dir site dev
```

## Deploy to Vercel

GitHub Actions builds the site and uploads the build (`.github/workflows/deploy-site.yml`), so the Vercel project needs no access to the repository and no Git connection. `vercel.json` here installs with pnpm and builds the packages before `next build`.

1. **Create the project** once, from the repository root, after `npx -y vercel@65.4.0 login`:

   ```bash
   npx -y vercel@65.4.0 link --yes --project askdare
   ```

   Then, in the project's settings on vercel.com, set **Root Directory** to `site`.
2. **Variables** in the Vercel project (Production):

   | Variable | Value |
   | --- | --- |
   | `OPENAI_API_KEY` | A key from a dedicated OpenAI project with a hard spend limit |
   | `CHAT_SECRET` | A new secret: `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` |
   | `ASKDARE_MODEL` | A current model, e.g. the one in `.env.example` |
   | `KB_VECTOR_STORE_ID` | The demo bots' documents (Brightloop), synced with `pnpm --dir site kb:sync` |
   | `DOCS_VECTOR_STORE_ID` | The docs chat's store, synced with `node site/scripts/docs-kb.mjs` |
   | `ASKDARE_GALLERY` | Optional: `1` to serve `/gallery` |
   | `ASKDARE_EVAL_GRADER_MODEL`, `ASKDARE_EVAL_FLEX` | Optional: the grader model for `askdare eval`'s graded checks on the docs cases, and `1` to run eval on OpenAI's Flex tier. Without a grader, a run that reaches a case with graded checks stops |
   | `HANDOFF_WEBHOOK_URL`, `HANDOFF_WEBHOOK_SECRET` | Optional: a test webhook (https, Standard Webhooks `whsec_…`) that "Talk to a person" posts to; without them the log gets a line per request. Never a real support inbox: the demo promises nobody an answer |
   | `ADMIN_SECRET` | Optional: turns on the admin console at `/api/chat/admin` with the dashboard. 32+ random characters, different from `CHAT_SECRET`; store it as **Secret**. With the console on, the admin store keeps visitors' messages and answers (transcripts) for the conversation review, for 30 days |
   | `ADMIN_ALLOW`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ADMIN_SESSION_SECRET`, `IDENTITY_SECRET` | Optional: the askdare team opens the console from `/admin` with Google, without `ADMIN_SECRET`. See [Console sign-in](#console-sign-in) |
   | `CRON_SECRET` | With `ADMIN_SECRET`: the bearer token Vercel Cron sends to the daily sweep (`/api/cron/sweep`, scheduled at 03:00 UTC in `vercel.json`), which deletes admin records older than 30 days. 16+ random characters, different from the others; store it as **Secret**. Without it the route answers `404` and nothing is swept, so `askdare doctor` warns once records outlive the retention |

   Add each with `npx -y vercel@65.4.0 env add <NAME> production`, which asks for the value, or in the project's settings. Store `OPENAI_API_KEY` and `CHAT_SECRET` as **Secret** and the rest as **Config** (`--type config`). The build runs in GitHub Actions, where `vercel pull` gets only a placeholder for a Secret. That is fine for the key and the secret, which the chat reads when it runs, but the pages read the model and the store IDs while they build.
3. **GitHub:** in the `vercel` environment (only `main` may use it), add the secret `VERCEL_TOKEN` (a token from vercel.com → Account Settings → Tokens). The team and project IDs are in `deploy-site.yml` (from `.vercel/project.json` after step 1). Then set the repository variable `VERCEL_DEPLOY` to `true`. Every push to `main` that touches the site, the packages or the docs deploys; Actions → Deploy site → Run workflow deploys by hand.
4. **Shared limits (optional).** Vercel runs several instances at once, and each counts the limits on its own. Accept Upstash's terms once (vercel.com → Integrations → Upstash, or the link the command below prints), then create a free database in the region the functions run in (`iad1` by default), for Production only:

   ```bash
   npx -y vercel@65.4.0 integration add upstash/upstash-kv --name askdare-limits --billing-plan free --meta primaryRegion=iad1 --meta autoUpgrade=false -e production --no-env-pull
   ```

   `autoUpgrade=false` keeps it on the free plan when it reaches the limits. The database adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` to the project, and after the next deploy the chat route uses `@boldare/askdare-upstash`. The command also copies Upstash's agent skills into `.agents/` and `.claude/skills/`; delete them, since skills here are reviewed first (`.claude/skills/sources.json`).
5. **The docs chat** syncs on every deploy once the `vercel` environment on GitHub has the secret `OPENAI_API_KEY` (the key of the project with a spend limit): only changed pages upload, and citations link to the site. The store's ID comes from the Vercel project's `DOCS_VECTOR_STORE_ID`; the sync stops if it's missing rather than create a new store.
6. **Check the live site**. The second command syncs the docs by hand, for example after the address changes:

   ```bash
   npx @boldare/askdare doctor --url https://<project>.vercel.app --env-file <a file with the production CHAT_SECRET>
   ```

   ```bash
   SITE_URL=https://<project>.vercel.app node site/scripts/docs-kb.mjs
   ```

## Console sign-in

The askdare team opens the console of the live site from **`/admin`** with their Google account. The site signs them in (OpenID Connect's code flow with PKCE, through `openid-client`), keeps their verified email in one cookie on `/admin` until the console opens (8 hours at most), and goes straight on to `/api/chat/admin` with a 5-minute identity token (`sub` the email, audience `askdare:admin`, signed with `IDENTITY_SECRET`), as `docs/admin.md` shows for any app. askdare checks the token against `ADMIN_ALLOW`, as `chat.ts` passes it to `console.allow`, and gives the account the role and bots its entry names (ADR-0034); `/admin` reads the list with the same code (`admin-allow.ts`) and matches the email part of each entry. No passwords, no sign-up: only the listed accounts get in, and removing one from `ADMIN_ALLOW` (and redeploying) shuts it out at its next request, on `/admin` and in the console. `ADMIN_SECRET` stays as the way in on preview deployments, whose addresses Google doesn't know, and when Google sign-in is broken: keep it set, but don't share it.

A listed account goes straight on to the console right after Google. Opening the console uses the session up, so the console's own **Sign out** really signs out: `/admin` then asks for Google again. `/admin` signs the token from the browser once the page has loaded (a server action that checks the session and `ADMIN_ALLOW` again), puts it only in the URL's fragment, and replaces itself in the history with the console, so Back doesn't open it again. An account that isn't listed sees "This account has no access" and **Sign out**; one that is but whose session or listing ended in between lands on `/admin?signout`, which shows where it stands (no access, or Sign in again).

- **Sign out** of the site: open **`/admin?signout`**. It stays on the page, with **Sign out** and **Open the console**. The console's own **Sign out** ends only the console's 15-minute session; the `/admin` cookie stays, so `/admin` would open the console again.
- **Reloading the console** shows its own sign-in page (askdare keeps the console's session in memory only), whatever the token's age; it never loops. Open `/admin` again for a fresh token.

| Variable | Value |
| --- | --- |
| `ADMIN_ALLOW` | The team's Google emails, comma-separated, lowercase, each optionally with a role (`viewer`, `reviewer`, `developer` or `owner`) and the bots it may see, joined by `+`: `ana@boldare.com:owner,bob@boldare.com:reviewer:support+sage,cy@boldare.com`. An email without a role is a `developer` on every bot. A role askdare doesn't know is a setup error, reported at the console's first request; a bot no bot ID matches is only a warning in the log |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The OAuth client from step 1 below |
| `ADMIN_SESSION_SECRET` | Encrypts the `/admin` cookie. A new secret, 32+ characters, different from every other |
| `IDENTITY_SECRET` | Signs the console's identity token. A new secret, 32+ characters, different from every other. It also lets the chat verify visitors' identity tokens, but the site sends none, so nothing changes for visitors |

Without the Google client or either secret, `/admin` says the sign-in isn't configured and points to `ADMIN_SECRET`; the log says once if a secret is too short or reused. `ADMIN_OIDC_ISSUER` replaces Google with a provider on this machine (`http://127.0.0.1:…`) for the e2e tests' mock; leave it unset everywhere else.

Setting it up, once, by a maintainer:

1. **The Google OAuth client.** In [Google Cloud console](https://console.cloud.google.com), in a project for the site:
   1. **Google Auth Platform → Branding:** app name `askdare console`, a support email, and the authorized domain `vercel.app`.
   2. **Audience:** **Internal** if the project belongs to the boldare.com Google Workspace (only Boldare accounts can then sign in at all), otherwise **External**, published to **In production**: the app asks only for `openid` and `email`, which need no verification by Google.
   3. **Data access:** the scopes `openid` and `.../auth/userinfo.email`, nothing else.
   4. **Clients → Create client:** type **Web application**, name `askdare site`, **Authorized redirect URIs** `https://askdare.vercel.app/admin/callback` and `http://localhost:3000/admin/callback`. No JavaScript origins. Copy the client ID and secret straight into the next step, not into a chat or a file.
2. **The secrets:** run this twice, once for `ADMIN_SESSION_SECRET` and once for `IDENTITY_SECRET`, and paste each output into the next step only:

   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. **Vercel**, Production only. Each command asks for the value; store these four as **Secret** (the site reads them when it runs, never while it builds):

   ```bash
   npx -y vercel@65.4.0 env add GOOGLE_CLIENT_ID production
   npx -y vercel@65.4.0 env add GOOGLE_CLIENT_SECRET production
   npx -y vercel@65.4.0 env add ADMIN_SESSION_SECRET production
   npx -y vercel@65.4.0 env add IDENTITY_SECRET production
   ```

   `ADMIN_ALLOW` may exist already: change it in the project's settings, or `npx -y vercel@65.4.0 env rm ADMIN_ALLOW production` and add it again with the emails and their roles.
4. **Deploy** (Actions → Deploy site → Run workflow, or the next push to `main`), then check by hand: a listed account at `https://askdare.vercel.app/admin` lands in the console straight after Google, and after **Sign out** in the console `/admin` offers Google again; an account that isn't listed sees "This account has no access" and no link; after an email is taken off `ADMIN_ALLOW` and the site redeployed, that account's open console signs out at its next request and `/admin` says it has no access.
5. **Locally:** the same variables in `site/.env.local`, with `ADMIN_ALLOW` holding your own email (`you@boldare.com:owner`), and `pnpm --dir site dev` on port 3000.

To take someone's access away, remove their email from `ADMIN_ALLOW` and redeploy. To sign everyone out of `/admin`, change `ADMIN_SESSION_SECRET`; to end every console session too, change `IDENTITY_SECRET` and `ADMIN_SECRET`.

Importing the repository in Vercel (Git integration) works too, with Root Directory `site` and `ENABLE_EXPERIMENTAL_COREPACK=1`, but it needs the Vercel GitHub app on the `boldare` organization.

Vercel's Hobby plan is free but meant for non-commercial use. For a company project, use a team plan or Vercel's open-source program. Before the site is public, work through `docs/going-public.md`.
