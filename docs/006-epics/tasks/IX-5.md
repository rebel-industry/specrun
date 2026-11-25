# IX-5 — Runner writes the index before verify and commit

Phase 2 · Needs: IX-3 · Implements: IXD-11 (runner part)

The runner keeps the index current in the worktree. It writes it before every verify round, so a
check step never sees a stale index, and before every task commit, so the index is part of the
task commit.

## Decisions

- **IXD-11** — "The runner writes it the same way (when there is something to index) in the
  worktree before every verify round and before every task commit, so the index is part of the
  task commit."
- Side effect: verify runs **before** the commit. Writing only at commit time would make a
  `specrun check` verify step fail as soon as an agent added an ADR or keywords.

## Read first

- `src/runner/runSpec.ts`:
  - the verify round that builds `steps` and calls `runVerify` (around lines 650–680);
  - `commitTask` (around line 486), where `PROGRESS.md` is written before `git.addAll()`.
- `src/index/syncIndex.ts` (IX-3) — `writeIndex(repoRoot, config)`
- `src/runner/runSpec.spec.ts` — how the tests set up a worktree, a fake session and inspect
  commits

## Changes

- `runSpec.ts`: call `writeIndex(worktree, config)` with the config in force at these two points:
  - right before the verify round runs its steps;
  - in `commitTask` right before `git.addAll()`.
  - Nothing to index (`null`) → do nothing. Don't log on each write.
- Nothing else in the runner changes: run log commits (`commitRunLog`) don't touch the index.

## Done when

- New `runSpec.spec.ts` cases:
  - a repo with a feature map or `adrDir`: the task commit contains the generated index file, and
    a verify step sees it already written (e.g. a verify command that fails when the file is
    missing);
  - a repo with neither: no index file is created.
- The existing `runSpec.spec.ts` and `runAll.spec.ts` cases pass unchanged.
