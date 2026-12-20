---
name: release
description: How changes to published askdare packages are versioned and released (Changesets, 0.x policy, public API snapshot, trusted publishing). Use when finishing a change to packages/*, when the public API changes, or when preparing a release.
---

# Releasing askdare

## For every change to a published package

1. Add a changeset with `pnpm changeset`. Pick the bump using the 0.x policy (ADR-0006):
   - **minor**: new features, and any breaking change while we are pre-1.0;
   - **patch**: fixes only, never breaking.

   Write the summary for users: what changed and what they must do.
2. If the public API changed on purpose, update the `.d.ts` snapshot and explain the change in the changeset. If it changed by accident, fix the code. The public surface is listed in ADR-0006.
3. Removing something requires a deprecation warning released at least one minor version earlier.
4. `pnpm check` must pass: lint, typecheck, test, build, publint, attw, no-leak and the size budgets of the asset build.

## Commits and branches

- Conventional Commits, one branch per change, merged into `main` with `--no-ff`.
- The changeset file is committed together with the change it describes.

## Release candidates

The repository is in Changesets pre-release mode (`.changeset/pre.json`, tag `rc`) while a minor version is in release candidates:

- `pnpm changeset version` turns the pending changesets into `0.N.0-rc.M` versions and `CHANGELOG.md` entries; the examples' dependency ranges (`examples/starter`, `examples/mission-control`) follow.
- In CI, `scripts/release-packages.mjs` releases them under the npm dist-tag `rc`. The repository variable `NPM_RELEASE_MODE` picks how:
  - `stage` (default): the user approves each version with 2FA before it goes live (npmjs.com → Staged Packages, or `npm stage approve <stage-id>`).
  - `publish`: live as soon as "Version packages" merges, with a git tag and a GitHub release. The trusted publisher on npm must allow `npm publish`.

  Changing the mode is the user's decision. Users install with `@rc`.
- For the release (such as 0.1.0): `pnpm changeset pre exit`, then `pnpm changeset version`, and it goes out under `latest`.
- For the next minor's candidates (such as 0.2.0-rc.0): only after that release, `pnpm changeset pre enter rc` in a pull request of its own. Merged into a repository still in pre mode, the work is numbered as another candidate of the previous version (a dry run showed `0.1.0-rc.5`).
- Go through `RELEASING.md` before and after every release.
- Before every release candidate: CI green on the commit (check, end-to-end in three browsers, Linux visual baselines, the builds of the starter and Mission Control) and the nightly canary green (it runs the tarball check, `pnpm verify:packs`). Locally, `pnpm test:visual` for the macOS baselines.

## Publishing (only with the user's explicit approval)

- **Until the publication step (plan step 4.6), nothing leaves this machine.** No `git push`, no `npm publish`, no remote repository.
- Once published, releases go only through CI:
  - the Changesets "version packages" PR;
  - npm **trusted publishing (OIDC)** with provenance.

  Never run `npm publish` locally, and never store an npm token.
