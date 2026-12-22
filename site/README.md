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
   | `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_HANDOFF_CHANNEL` | Optional, all three or none: the demo bot's "Talk to a person" becomes a live chat in a Slack thread, and the other bots' requests are posted there one way. Store the token and the signing secret as **Secret**. See [Live chat in Slack](#live-chat-in-slack) |
   | `ADMIN_SECRET` | Optional: turns on the admin console at `/api/chat/admin` with the dashboard. 32+ random characters, different from `CHAT_SECRET`; store it as **Secret**. With the console on, the admin store keeps visitors' messages and answers (transcripts) for the conversation review, for 30 days |
   | `ADMIN_ALLOW`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ADMIN_SESSION_SECRET`, `IDENTITY_SECRET` | Optional: the askdare team opens the console from `/admin` with Google, without `ADMIN_SECRET`. See [Console sign-in](#console-sign-in) |
   | `SPACEDEVS_API_KEY` | Optional: a Launch Library 2 key for Mission Control, only if the free 15 calls an hour per IP aren't enough on Vercel's shared addresses. Store it as **Secret**. See [Third-party APIs of the examples](#third-party-apis-of-the-examples); the other APIs there need no key |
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

## Third-party APIs of the examples

Mission Control (`/examples/space`, 0.9-d2) and the travel desk recipe (`docs/`, 0.9-d3) use other people's public APIs. Each was checked against its own terms on **2026-12-02**; check again before changing how the site calls one, and when a call starts failing. The rules for all of them:

- Only the server calls them, through the shared cache (`site/examples/space/cache.ts`), never the visitor's browser. The Space Devs and MET Norway ask for this, and it keeps visitors' IP addresses away from them.
- Every request sends `User-Agent: askdare-site/<version> (+https://github.com/boldare/askdare)`. MET Norway blocks requests without one, and The Space Devs ask for it.
- When an API is down or limits us, the tool answers from the cache if it has a copy and says how old it is, or returns `{ error }`, so the model says the data is unavailable and no card is drawn. The e2e tests answer from recorded JSON (`e2e/servers/space-apis.mjs`) and never call these APIs.
- No logo of NASA, The Space Devs or Yr, and nothing that suggests any of them endorses askdare or Boldare.

How Mission Control does it (`site/examples/space/`): `apis.ts` asks the three APIs and keeps a few fields, `cache.ts` holds the copies, and `tools.ts` defines the tools with the times below. The copies live in the site's Upstash database when one is connected (keys under `askdare-space:`, each kept as long as a stale copy may answer), so every instance shares them and one at a time refreshes a key; each instance also keeps a copy in memory. Without Upstash, each instance keeps its own. `<version>` is `@boldare/askdare`'s. `SPACE_WHERETHEISS_URL`, `SPACE_LAUNCH_LIBRARY_URL` and `SPACE_APOD_URL` replace the APIs' base URLs, for the e2e tests' fixture server; unset, the tools call the real APIs, and Launch Library 2 is `lldev.thespacedevs.com` under `next dev`. The APOD feed has no `media_type`: only a day from the JSON route says whether it is a video. The space bot's `limits.remoteCalls` (3 a turn, 30 a visitor and 300 for the bot a day, in `askdare.config.ts`) count every tool call, cached or not: the cache keeps wheretheiss.at and Launch Library 2 under their limits, and the counts bound the older APOD days a visitor can make the site ask NASA for. Its watchlist (`watchlist.ts`, 0.9-d7) uses the same database under `askdare-watchlist:`: one key per visitor's pseudonymous ID, expiring a day after the list's first launch, and calls no API of its own beyond the cached launch list.

| | wheretheiss.at | Launch Library 2 | NASA APOD | MET Norway Locationforecast | OpenHolidays API |
| --- | --- | --- | --- | --- | --- |
| Used by | Mission Control: `get_iss_position` | Mission Control: `get_next_launches` | Mission Control: `get_space_picture` | Travel desk recipe: the weather | Travel desk recipe: public holidays |
| Key | None | None; optional `SPACEDEVS_API_KEY` | None | None | None |
| Limit | 350 requests per 5 minutes, per IP | 15 requests an hour, per IP, without a key | None published | 20 requests a second, all of the site's traffic together | None published |
| Cache | 10 seconds | 10 minutes | Past dates 24 hours; today 1 hour | Until the `Expires` header | 24 hours |
| Credit | "Position: wheretheiss.at" | "Launch data: The Space Devs" | APOD's own credit line, "Astronomy Picture of the Day, NASA" | "Weather data from MET Norway" | "Holiday data: OpenHolidays API, ODbL" |

### wheretheiss.at: where the ISS is

- **Endpoints:** `https://api.wheretheiss.at/v1/satellites/25544` for the position (latitude, longitude, altitude in km, velocity in km/h, `visibility`, `timestamp`), and `https://api.wheretheiss.at/v1/coordinates/{lat},{lon}` for the country below, as `country_code`. Over the sea `country_code` is `??`, and no ocean names are given, so the card says "over the ocean".
- **Terms:** none published. The [developer page](https://wheretheiss.at/w/developer) and the [about page](https://wheretheiss.at/w/about) state no terms, licence, credit or commercial-use rule, and `/w/terms` is a 404. No key ("there is no authentication required"). The site is run by one person (© Linzig, LLC), is marked beta and promises no uptime.
- **Limit:** the docs say "roughly 1 per second"; the response headers say `X-Rate-Limit-Limit: 350` per `X-Rate-Limit-Interval: 5 minutes`. Vercel's outgoing addresses are shared with other customers, so the headers may report less than that.
- **Credit:** not required. The card says "Position: wheretheiss.at" with a link, as a courtesy.
- **Cache:** the API sends `Cache-Control: no-cache`, and the ISS moves about 7.7 km a second. Cache the position for 10 seconds (about 80 km, less than a pixel on the card's world map) and the country lookup with it.
- **When it's down:** a cached position no more than 10 minutes old, with its time on the card; then `{ error }`.

### Launch Library 2 (The Space Devs): the next launches

- **Endpoint:** `https://ll.thespacedevs.com/2.3.0/launches/upcoming/`. 2.3.0 is the supported version; 2.2.0 and older are unsupported. Use `hide_recent_previous=true`, or launches from the last 24 hours stay in `upcoming`. `https://lldev.thespacedevs.com` is the same API with stale, limited data and no limit: use it in local development, never in production.
- **Terms:** the [Space Devs FAQ, "Terms of use"](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_TSD.md#terms-of-use): the data may be used "in any way, shape, or form", without forwarding it "without adding value" (Mission Control summarizes and draws it), with no guarantee of accuracy. Commercial use isn't excluded. The OpenAPI document at [ll.thespacedevs.com/docs](https://ll.thespacedevs.com/docs) is under the Apache License 2.0.
- **Limit:** 15 calls an hour per IP without a key ([LL2 FAQ](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_LL2.md#is-ll2-free-to-use)). Vercel's outgoing addresses are shared, so other customers may use up those 15 calls. So: one request per refresh (`?limit=20&mode=normal&hide_recent_previous=true`), filtered by provider or pad from the cache rather than with a new request, at most 6 calls an hour. `GET /2.3.0/api-throttle/` shows the limit and the calls used and doesn't count against the limit. If a preview deployment's log shows 429s from it, the maintainer gets a key from a [Patreon tier](https://www.patreon.com/TheSpaceDevs) (the FAQ's [How do I get an API key?](https://github.com/TheSpaceDevs/Tutorials/blob/main/faqs/faq_LL2.md#how-do-i-get-an-api-key)) and sets `SPACEDEVS_API_KEY`, which the site sends as `Authorization: Token <key>`.
- **Credit:** "not mandatory, but is encouraged and appreciated". The card says "Launch data: The Space Devs" with a link to [thespacedevs.com/llapi](https://thespacedevs.com/llapi).
- **Images:** each launch's image carries its own licence, from about 40 (`/2.3.0/config/image_licenses/`): some are CC BY, others non-commercial, no-derivatives or "Unknown". The card shows no launch images or mission patches.
- **Cache:** the Space Devs "heavily encourage" caching on the server. The data changes a few times a day, and several times an hour near a launch. Cache the list for 10 minutes; the card's countdown runs in the browser from `net`.
- **When it's down or limits us:** the cached list, however old, with its time on the card (`net` and `status` may have changed); with no cached list, `{ error }`. The status page is [ll.thespacedevs.com/health_check/](https://ll.thespacedevs.com/health_check/).

### NASA APOD: the astronomy picture of the day

- **Endpoint:** NASA archived the APOD API at `api.nasa.gov/planetary/apod` on 2026-12-01 (the banner on [api.nasa.gov](https://api.nasa.gov/); on 2026-12-02 it answered 503). APOD now comes from NASA's science site, described in NASA's [APOD Feed And API User Guide](https://api.nasa.gov/assets/files/apod/APOD-APIs-and-RSS-info.pdf):
  - `https://science.nasa.gov/wp-json/wp/v2/apod-basic/{YYMMDD}` for one day (for example `261202`), with `date`, `title`, `permalink`, `media_type` (`image`, `video` or `iframe`), `explanation` (HTML), `credit` and `copyright` (HTML with links), `alt` and `hdurl` (on `assets.science.nasa.gov`);
  - `https://science.nasa.gov/feed/apod-basic/`, an RSS feed of the last 30 days with the same fields.

  On 2026-12-02 the RSS feed answered in under a second, while the JSON route often took more than 30 seconds for a date that wasn't cached. Read today's and recent pictures from the feed; use the JSON route for older dates, with a 10-second `timeoutMs`.
- **Key:** none. The new endpoints don't take one, so the site needs no NASA key. (The old API's limits, for the record: `DEMO_KEY` 30 an hour and 50 a day per IP, a free key 1,000 an hour.)
- **Terms and image rights:** no terms for the endpoints. The [APOD about page](https://science.nasa.gov/apod/apod-about) says some images are copyrighted, that using them "publicly or commercially" needs the owner's permission, and that "Neither NASA nor APOD can grant permission". NASA's own images are public domain, but [NASA's media guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/) ask that NASA be credited and that nothing suggests NASA endorses a commercial product, and NASA's insignia and logos aren't public domain. The plan was to show the image when it is public domain (credited only to NASA or another US government source) and only a link otherwise, but the endpoints can't tell the two apart: in the 30 entries of the feed on 2026-12-02, `copyright` always equals `credit`, and every entry's HTML has the same "Image Credit & Copyright:" label, NASA's own pictures included. A rule on the credit's names would have shown none of those 30, since each NASA one also names a processor, ESA or a licence ("Processing & License: …"). So the card shows the title, the date, the credit line and a link to the picture on NASA's site (`permalink`), and never the image. If the feed later marks copyright separately again, revisit this. A `video` or `iframe` gets the same link and no player.
- **Credit:** APOD's own credit line from `credit`, as plain text with its links, then "Astronomy Picture of the Day, NASA" linked to the `permalink`.
- **Cache:** the endpoints send `Cache-Control: max-age=60`. A past date's picture doesn't change: cache it for 24 hours. Cache today's for 1 hour, since the pages don't say when the next one appears.
- **When it's down:** the cached entry for that date; then `{ error }`.

### MET Norway Locationforecast 2.0: the weather (travel desk recipe)

- **Endpoint:** `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat={lat}&lon={lon}`, HTTPS and `GET` only, gzip; coordinates with at most 4 decimals (5 or more get a 403).
- **Terms:** [Terms of Service](https://api.met.no/doc/TermsOfService) (last revised 2026-11-05) and [Licence](https://api.met.no/doc/License): the data is under the [Norwegian Licence for Open Government Data (NLOD) 2.0](https://data.norge.no/nlod/en/2.0) and [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Commercial use is allowed: the [FAQ](https://docs.api.met.no/doc/FAQ) answers "Is this API free, even for commercial use?" with "Yes!". The terms must be "read, understood and accepted by a human in authority" before use: Boldare's maintainer accepted them on 2026-12-02. Changes to the terms are announced on the mailing list on the [support page](https://api.met.no/doc/support); read them again when one comes. "Yr" may not be used in a service's name, nor its logo.
- **Identification:** every request sends an identifying `User-Agent` with a contact: an email address, a website with technical contact details, or a repository. Missing or generic ones (Node's default `fetch` included) get a 403, and imitating a browser's breaks the terms. The recipe takes the `User-Agent` as a required setting, so a developer who copies it sends their own and never the site's.
- **Limit:** under 20 requests a second for the whole application; more needs an agreement. Throttled requests get a 429. A 203 means the API version is deprecated.
- **Credit:** "Weather data from MET Norway", with a link to [api.met.no](https://api.met.no/) and to the CC BY 4.0 licence. It may be on a separate page if that is easy to find. Daily summaries are derived data: say that they are derived and not MET Norway's responsibility, for example "Daily summaries based on data from MET Norway".
- **Cache:** never request again before the `Expires` header's time; send `If-Modified-Since` with the last `Last-Modified` and keep using the cached copy on a 304. Forecasts update every hour in the Nordic area and every 6 hours elsewhere, so wait at least half of that before asking again. Never schedule requests on the hour.
- **When it's down:** the site serves no travel desk bot, so it calls MET Norway only if a recipe's code runs, never in the build or the e2e tests. The recipe's tool returns the cached forecast while it hasn't expired, then `{ error }`; it treats a 403 as a setup error (a missing `User-Agent` or too many decimals), not as an outage. No SLA: "There are no guarantees of delivery".

### OpenHolidays API: public holidays (travel desk recipe)

- **Nager.Date doesn't qualify.** `date.nager.at` now redirects to `nagerholidays.com`, whose [terms](https://nagerholidays.com/legal/termsofservice) (2023-09-15) allow the Web API for "private or non-profit projects" and require "active sponsorship" for commercial ones. Not on a company site without a sponsorship.
- **The replacement, chosen by the maintainer on 2026-12-02:** [OpenHolidays API](https://www.openholidaysapi.org/en/), as the travel desk's holidays tool. Its [FAQ](https://www.openholidaysapi.org/en/faq/) says commercial use is permitted and free; the data is under the [ODbL](https://opendatacommons.org/licenses/odbl/), which asks for a credit: "Holiday data: OpenHolidays API, ODbL", with links. No key and no published limit. It covers 36 countries, most of them in Europe, plus Brazil, Mexico and South Africa: `https://openholidaysapi.org/PublicHolidays?countryIsoCode=PL&validFrom=2026-12-01&validTo=2026-12-31&languageIsoCode=EN`. Holidays for a year don't change: cache them for 24 hours. When it's down, the tool returns `{ error }` and the recipe still answers the weather. The [data's licence](https://github.com/openpotato/openholidaysapi.data/blob/main/LICENSE) is the ODbL; the service's code is AGPL-3.0, which doesn't apply to calling it. Without network access, the `date-holidays` package (ISC, with data under CC BY-SA 3.0, 207 countries) is the other option.

## Console sign-in

The askdare team opens the console of the live site from **`/admin`** with their Google account. The site signs them in (OpenID Connect's code flow with PKCE, through `openid-client`), keeps their verified email in one cookie on `/admin` until the console opens (8 hours at most), and goes straight on to `/api/chat/admin` with a 5-minute identity token (`sub` the email, audience `askdare:admin`, signed with `IDENTITY_SECRET`), as `docs/admin.md` shows for any app. askdare checks the token against `ADMIN_ALLOW`, as `chat.ts` passes it to `console.allow`, and gives the account the role and bots its entry names (ADR-0034); `/admin` reads the list with the same code (`admin-allow.ts`) and matches the email part of each entry. No passwords, no sign-up: only the listed accounts get in, and removing one from `ADMIN_ALLOW` (and redeploying) shuts it out at its next request, on `/admin` and in the console. `ADMIN_SECRET` stays as the way in on preview deployments, whose addresses Google doesn't know, and when Google sign-in is broken: keep it set, but don't share it.

A listed account goes straight on to the console right after Google. Opening the console uses the session up, so the console's own **Sign out** really signs out: `/admin` then asks for Google again. `/admin` signs the token from the browser once the page has loaded (a server action that checks the session and `ADMIN_ALLOW` again), puts it only in the URL's fragment, and replaces itself in the history with the console, so Back doesn't open it again. An account that isn't listed sees "This account has no access" and **Sign out**; one that is but whose session or listing ended in between lands on `/admin?signout`, which shows where it stands (no access, or Sign in again).

- **Sign out** of the site: open **`/admin?signout`**. It stays on the page, with **Sign out** and **Open the console**. The console's own **Sign out** ends only the console's 15-minute session; the `/admin` cookie stays, so `/admin` would open the console again.
- **Reloading the console** shows its own sign-in page (askdare keeps the console's session in memory only), whatever the token's age; it never loops. Open `/admin` again for a fresh token.

| Variable | Value |
| --- | --- |
| `ADMIN_ALLOW` | The team's Google emails, comma-separated, lowercase, each optionally with a role (`viewer`, `reviewer`, `developer` or `owner`) and the bots it may see, joined by `+`: `ana@boldare.com:owner,bob@boldare.com:reviewer:demo+space,cy@boldare.com`. An email without a role is a `developer` on every bot. A role askdare doesn't know is a setup error, reported at the console's first request; a bot no bot ID matches is only a warning in the log |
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

## Live chat in Slack

With `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` and `SLACK_HANDOFF_CHANNEL`, the demo bot's handoffs become live chats ([ADR-0044](../docs/adr/0044-live-chat.md), [`@boldare/askdare-slack`](../packages/askdare-slack/README.md)):
- each "Talk to a person" opens a thread in the channel;
- the team answers the visitor from the thread, and the replies show with the person's name and Slack picture (the visitor's browser loads it from Slack);
- a ✅ on any message of the thread ends the chat, and the bot answers again.

To set it up:
1. **Create the app.** In api.slack.com/apps, use Create New App → From a manifest, with [the add-on's manifest](../packages/askdare-slack/README.md#set-up-slack). Keep `users:read`, since the demo shows names. Set the Request URL to `https://<host>/api/chat/handoff/slack`.
2. **Install and invite.** Install the app to the workspace (an admin may have to approve it), then invite it to a channel of its own with `/invite @<app>`.
3. **Set the variables.** Locally they go in `site/.env.local`; on Vercel they go in Production (see the table above). The values are:
   - `SLACK_BOT_TOKEN`: the Bot User OAuth Token (`xoxb-…`) from OAuth & Permissions;
   - `SLACK_SIGNING_SECRET`: from Basic Information;
   - `SLACK_HANDOFF_CHANNEL`: the channel's ID, from its details (`C…`).

   Never commit them.
4. **Locally, open a tunnel to the site.** Slack has to reach the route, for example with `cloudflared tunnel --url http://localhost:3000`, with the port the site runs on. Put the tunnel's address in the Request URL until Slack shows Verified. On Vercel, use the deployment's address.

A public demo lets anyone post to the channel, within the bot's handoff limits. Use a channel for the demo only, never a real support queue. With several Vercel instances, connect Upstash (step 4 of the deploy) so that the limits are shared.

