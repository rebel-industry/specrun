# SW-6 — Runs take their locks through the Spec workspace

Phase 1 · Needs: SW-2 · Implements: SWD-4, SWD-6, SWD-7

`run <spec>`, `run --all` and the improve session each build the lock set of a run by hand, and
the improve session has its own workspace rule. Move all three to the Spec workspace from SW-2:
one `acquireRunLocks` call with one release, and the workspace's location and branch.

## Decisions

- **SWD-6** — `acquireRunLocks` takes, in this order: every spec of `specs`, `SHARED_ID` when
  `shared`, `CHECKOUT_LOCK` when `!config.worktree`; pid `deps.pid ?? process.pid`, `isAlive`
  default `isProcessAlive`, each through `acquireLock(lockFile(…))`. On a failure it releases
  the ones taken (reverse order) and rethrows. It returns one `Lock` whose `release()` releases
  all in reverse order. Callers: `runSpec` (`{ specs: [spec], shared }`), `runAll`
  (`{ specs: names, shared: true }`), the improve session (`{ specs, shared }`).
- **SWD-4** — `specBranch(name, spec) = spec.branch ?? specrun/<name>`, the spec's own branch.
  `workspace.branch()` = `SHARED_BRANCH` when `shared`, else `specBranch(…)`. Every branch
  derivation in `src/` (outside specs) goes through these two.
- **SWD-7** — The regression test from SW-1 (`ownWorkspaces` with a custom `branch:`) stays
  green.
- Side effects:
  - `runAll` today takes `.all` first, then every spec. SWD-6 orders specs, then `.all`. The
    locks are try-acquire and reentrant for the same pid (`runSpec` takes each spec's lock again
    inside `run --all`), so the order changes nothing observable.
  - `ownWorkspaces` must compare against the spec's **own** branch (`specBranch`), never
    `branch()`. For a spec that ran shared, `branch()` returns `specrun/all`, which always exists
    during `run --all`.
  - `runSpec` keeps deciding shared vs. own from `options.workspace`. Its branch is
    `SHARED_BRANCH` when shared, else `specBranch` of the spec loaded from `repoRoot`, as today.

## Read first

- `src/runner/runSpec.ts` — the lock/branch block (lines 285–296) and where `locks` is released
  (search `release()`)
- `src/runner/runAll.ts` — `ownWorkspaces` (lines 97–112, as SW-1 left it), `acquireAll` (lines
  207–219) and its caller and release; `sharedWorktreePath` use in `planAll` (line 388)
- `src/runner/improveRun.ts` — `workspaceOf` (lines 134–143), `takeLocks` (lines 145–162) and
  their callers
- `src/runner/improveRun.spec.ts` — "logs one failure line without an event when another run
  holds the lock" (line 432)
- `src/runner/runSpec.spec.ts`, `src/runner/runAll.spec.ts` — the `isAlive` / lock cases that
  must stay green
- The Spec workspace module from SW-2

## Changes

- `runSpec.ts`: replace `take` / `locks` with one `acquireRunLocks` handle, released where the
  array was released. The branch goes through the module (`SHARED_BRANCH` / `specBranch`).
- `runAll.ts`: delete `acquireAll` in favour of `acquireRunLocks`. `ownWorkspaces` uses
  `specWorkspace(…).kind === 'own'` for the worktree and `specBranch` for the branch.
- `improveRun.ts`: delete `takeLocks` in favour of `acquireRunLocks`. `workspaceOf` uses the
  module. Shared: `specs > 1` or the owner's workspace `shared`. The cwd is the shared
  workspace's path when shared, else the owner's workspace path; without worktrees the cwd stays
  `repoRoot` as today.
- Comments that say "the same locks a run of these specs takes" go away with `takeLocks`.

## Done when

- `grep -rn "acquireLock(\|lockFile(" src --exclude=*.spec.ts` finds only `src/runner/lock.ts`
  and the module.
- `grep -rn 'specrun/\${' src/runner --exclude=*.spec.ts` finds nothing.
- The SW-1 regression cases and all existing `runSpec`, `runAll` and `improveRun` cases pass
  unchanged.
- `npm run check` is green.
