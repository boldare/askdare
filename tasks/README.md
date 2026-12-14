# Tasks

Open roadmap work, one file per task. [ROADMAP.md](../ROADMAP.md) says what each release contains; this folder holds the briefs for the work that is next. GitHub issues are for bug reports and feature requests from users, not for roadmap tasks.

## Rules

- **One file, one task, one branch, one pull request.** The file is the whole brief for whoever picks it up, person or agent. If it isn't enough, improve the file rather than passing context around.
- **File names** are `<release>-<id>-<short-name>.md`, for example `0.4-1a-texts-per-language.md`. The id gives the order inside a release.
- **Status lives in the file,** on the `Status` line:
  - `ready`: every task it depends on is done;
  - `blocked`: it waits for the tasks under "Depends on";
  - `in progress`: someone works on it, on the branch named in the file.
- **The pull request that finishes a task deletes its file.** The changeset, the ADRs and git history keep the record, so this folder only ever lists open work.
- **Only the next release gets task files,** with two exceptions:
  - a decision (an ADR) that the release after it needs gets its task file one release ahead, so the code isn't kept waiting;
  - the studio track runs beside the core releases and has its own files, `studio-<id>-<short-name>.md`.

  Anything further out is a line in the roadmap until it is planned.
- **Hot files** (listed in the roadmap) are changed by one task at a time. Tasks that don't touch them can run side by side.

## Automated tasks

Tasks with the `ready` status can be shipped by [claude-rollout](https://github.com/boldare/claude-rollout): a driver on the maintainer's machine starts headless Claude Code agents in containers, one per task. For each task, an agent turns the file into a brief and checks it against the code, an implementer opens the pull request as a bot account and waits for green CI, and an independent verifier tries to refute it. The driver merges it (squash) only after the maintainer approves it on GitHub.

- A task file is the source of its brief, so everything an agent needs is in the file: the base branch, the files, what not to touch and a Definition of Done that can be checked.
- Hot files and dependencies between tasks become `deps` in the rollout's manifest, so tasks that share them never run side by side.
- What agents can't do stays with the maintainer: decisions (ADRs), `/security-review`, live checks with real keys, the first release of a new package and merging `release/x.y` into `main`. A task that needs one of these says so in its Definition of Done.

The rollouts' manifests and plans stay on the maintainer's machine, outside the repository.

## Template

```markdown
# <id>. <Title>

- **Status:** ready | blocked | in progress (`<branch>`)
- **Release:** 0.x
- **Lane:** Core | Ports | Add-ons | Hygiene | CI | Decisions | Docs | Spikes
- **Touches hot files:** No | Yes (which)
- **Changes the public API or the protocol:** No | Yes: API snapshot, ADR-0006 and a minor changeset | Yes: protocol, additive within v1
- **Depends on:** none | <ids>

## Goal

One or two sentences: what is true when this is done, for the user of askdare.

## Decisions to read first

ADRs and docs pages.

## Files and area

Where the change goes. Name existing functions to reuse.

## Don't touch

Files that other tasks own right now, and work that belongs to another task.

## Definition of Done

- [ ] Unit tests for the new behavior
- [ ] Docs updated
- [ ] Changeset (for changes to published packages)
- [ ] `pnpm check` passes
```
