# Release checklist

For maintainers: everything to check before and after a release, in order. Copy it into the release pull request and tick it there. How releases work is in [CONTRIBUTING.md](CONTRIBUTING.md#releasing) and the `release` skill.

## 1. Code

- [ ] Every change is on `main` (or the integration branch, such as `release/0.2`), merged with `--no-ff`. No unmerged branches belong to this release.
- [ ] Every change to a published package has a changeset (`.changeset/*.md`), with the right bump (ADR-0006: minor for features and anything breaking before 1.0, patch for fixes only) and a summary written for users.
- [ ] The size budgets are reset to the size plus 1 KiB, up or down, with a line in `BUDGETS.md` (ADR-0049); the loader's stays as it is.
- [ ] A changed public API is on purpose: the snapshot (`packages/askdare/api/askdare.api.txt`) is updated, and ADR-0006 lists every new export.
- [ ] Security-relevant work had `/security-review` and `/code-review`, and their findings are fixed or written down.
- [ ] CI is green on that commit: `pnpm check` on Node 22, 24 and 26 (it type-checks the starter too), end-to-end in three browsers and on a phone (Chromium on Android, WebKit on an iPhone), the visual baselines on Linux, the builds of the starter and Mission Control (`examples/mission-control`), the packed packages in a fresh app (`pnpm verify:packs`), published types on every TypeScript version, CodeQL and the secret scan.
- [ ] The last nightly canary (`.github/workflows/canary.yml`) is green: tomorrow's Next.js and today's OpenAI SDK in three browsers, and `pnpm verify:packs` (the packed packages in a fresh `create-next-app`, `init`, `doctor`, both bundlers and a chat against the mock). Red, or older than the release commit? Run it from the Actions tab (Run workflow).
- [ ] The live smoke of `@boldare/askdare-s3` against AWS S3 and R2 (`pnpm smoke packages/askdare-s3`, [Live testing](docs/live-testing.md#the-s3-file-store-against-aws-s3-and-r2)) passed, when the add-on changed since the last release.
- [ ] The live smoke of `@boldare/askdare-hubspot` against a HubSpot developer test account (`pnpm smoke packages/askdare-hubspot`, [Live testing](docs/live-testing.md#the-hubspot-handoff-against-a-test-account)) passed, when the add-on changed since the last release.
- [ ] The live smoke of `@boldare/askdare-zendesk` against a Zendesk trial (`pnpm smoke packages/askdare-zendesk`, [Live testing](docs/live-testing.md#the-zendesk-handoff-against-a-trial-account)) passed, when the add-on changed since the last release.
- [ ] The live run of `@boldare/askdare-slack` in a free Slack workspace (`pnpm smoke packages/askdare-slack` and the round trip through a tunnel, [Live testing](docs/live-testing.md#the-slack-live-channel-in-a-free-workspace)) passed, when the add-on changed since the last release.
- [ ] The live smoke of `@boldare/askdare-anthropic` on Anthropic's API (`pnpm smoke packages/askdare-anthropic`, [Live testing](docs/live-testing.md#claude-straight-from-anthropic)) passed on Sonnet or Opus, when the add-on changed since the last release.
- [ ] Locally, only what CI can't see: `pnpm test:visual` on macOS (CI compares the `-linux` baselines; after a change to the look, refresh both with `pnpm test:visual:update` and `scripts/visual-linux.sh`).
- [ ] A new package is listed in `scripts/published-packages.mjs`, which both the release job and `pnpm verify:packs` read (a test fails when one is missing).
- [ ] The dry run gives the versions you expect: in a throwaway worktree, `pnpm changeset version`, then read the `version` of each `packages/*/package.json`.

## 2. Documentation

- [ ] `docs/whats-new.md` starts with this release: a few lines per larger change, each with a link to its guide.
- [ ] `README.md`: the install command fits the release (`@rc` during release candidates, plain once it is `latest`), and "New in" names this release in one sentence. A feature joins the four topics of "What you get" only when it changes what askdare is; the rest live in the guides. `node scripts/npm-readme.mjs` writes `packages/askdare/README.md` from it.
- [ ] `docs/add-ons.md` lists every add-on.
- [ ] Each add-on's `README.md` (`packages/askdare-upstash`, `packages/askdare-otel`, `packages/askdare-postgres`, `packages/askdare-admin`, `packages/askdare-s3`, `packages/askdare-mcp`, `packages/askdare-hubspot`, `packages/askdare-zendesk`, `packages/askdare-slack`, `packages/askdare-ai-sdk`, `packages/askdare-ag-ui`, `packages/askdare-anthropic`).
- [ ] `docs/`: every new feature has a guide or a section, `configuration.md` lists every new option, `cli.md` every command, `styling.md` every new part, `texts.md` every new text key, and `privacy.md` everything new the chat stores or sends.
- [ ] Nothing describes features of a later version as available, and nothing says "to come".
- [ ] `llms.txt` and `skills/askdare/SKILL.md` know the new features.
- [ ] `docs/adr/README.md` lists every ADR with its current status; `THREAT_MODEL.md` covers new threats.
- [ ] `examples/starter` is still exactly what `init` writes.
- [ ] The "Version packages" pull request moved `@boldare/askdare`'s range to the new version in both examples, `examples/starter/package.json` and `examples/mission-control/package.json`, so a copy made with `create-next-app --example` installs it.

## 3. Website

- [ ] The home page (`site/app/(site)/page.tsx`): `NEW` holds this release's three or four largest changes and the version in its title, and last release's are gone. What lasts is in `FEATURE_GROUPS`, in one of its four groups.
- [ ] `/examples` (`site/app/(site)/examples/page.tsx`) shows every live example and recipe, and the docs navigation (`NAV` in `site/app/(site)/docs/_lib/content.ts`) lists every new guide in the group a reader would look in. A group past eight guides is split.
- [ ] The pictures show the product as it is now. After a change to the chat's look, the console or the site's bots: `record:console` and `edit:console` in `tools/recording` for the console's screenshots and video, then `node site/scripts/readme-images.mjs` against the site's dev server (`ASKDARE_GALLERY=1`) for the README's pictures and the link preview. Their descriptions in `README.md` and `docs/admin.md` still match.
- [ ] Locally, every page renders without console errors, including `/docs` and its search.
- [ ] After the merge into `main`, the deployment (`.github/workflows/deploy-site.yml`) succeeds, and the chat answers on https://askdare.vercel.app.
- [ ] Vercel's environment has what new features need. Store as Secret only `OPENAI_API_KEY`, `CHAT_SECRET`, `ADMIN_SECRET` (it signs into the admin console at `/api/chat/admin`) and, when the demo posts handoffs to a test webhook, `HANDOFF_WEBHOOK_SECRET`; `HANDOFF_WEBHOOK_URL` and the rest stay plain. See `site/README.md` for every variable.

## 4. GitHub

- [ ] The repository's description, website and topics still fit.
- [ ] The `main` ruleset requires the checks CI runs now: a renamed or new job must be added there, or merging blocks.
- [ ] The `npm` environment: only `main` may deploy, and it holds `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY`.
- [ ] Variables: `NPM_TRUSTED_PUBLISHING=true`, and `NPM_RELEASE_MODE` set to what you intend (`publish` or `stage`).
- [ ] Security: Dependabot alerts and private vulnerability reporting stay on. Secret scanning and push protection are worth turning on (Settings → Code security).
- [ ] The release pull request's description is current, and the issues it resolves are linked.

## 5. npm

- [ ] A package's first release: it doesn't exist on npm yet, so trusted publishing can't create it, and the release job publishes nothing while a package in the release is missing from npm. Publish its first version by hand with 2FA, then add the trusted publisher (repository `boldare/askdare`, workflow `release.yml`, environment `npm`) with "Allow npm publish".
- [ ] Each existing package's trusted publisher allows `npm publish` when `NPM_RELEASE_MODE=publish`.
- [ ] After "Version packages" merges: each version is on npm with provenance, under the right dist-tag (`rc` for a release candidate, `latest` for a release), and its README shows on the package page.
- [ ] `npm install @boldare/askdare@<version>` works in a fresh app.

## 6. Versions

- [ ] **A release (such as 0.1.0):** a pull request with only `pnpm changeset pre exit`, then the "Version packages" pull request. In the same release, `README.md` drops `@rc` from the install command and the npm badge.
- [ ] **The next release candidates (such as 0.2.0-rc.0):** only after the release before them is out. Merge the integration branch into `main`, then run `pnpm changeset pre enter rc` in a pull request of its own. Without it, Changesets numbers the work as another release candidate of the previous version.
- [ ] `@boldare/openai-assistant` stays deprecated on npm with its pointer to the migration guide (`npm view @boldare/openai-assistant deprecated`).

## 7. After the release

- [ ] The GitHub release exists, with the changelog.
- [ ] The website shows the new version's documentation, and the home page, `/examples` and `/docs/whats-new` name this release.
- [ ] Merged branches are deleted, locally and on GitHub, and the integration pull request is closed.
- [ ] The news is shared where users will see it.
