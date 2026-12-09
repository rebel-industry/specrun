# SW-4 — CLI commands read the Spec workspace; activeSpecFiles goes

Phase 1 · Needs: SW-3 · Implements: SWD-1, SWD-4, SWD-5, SWD-8, SWD-9

The remaining users of `activeSpecFiles` are in `src/cli/`. Move them to the Spec workspace from
SW-2 and delete `ActiveSpecFiles` / `activeSpecFiles` from `src/cli/cliDeps.ts`. `set`, `analyze`
and `status` use the module's run-held answers, and `status` shows the workspace's branch.

## Decisions

- **SWD-1** — […] It absorbs […] `ActiveSpecFiles` / `activeSpecFiles` from `src/cli/cliDeps.ts`
  (deleted). The words "live copy" and "active spec files" no longer appear in code identifiers or
  comments.
- **SWD-4** — `workspace.branch()` = `SHARED_BRANCH` when `shared`, else
  `specBranch(name, loadSpec(path, config, name).spec)`. Every branch derivation in `src/`
  (outside specs) goes through `specBranch` / `branch()`.
- **SWD-5** — `heldBy()` = `readLockPid(lockFile(repoRoot, name))` when that pid `isAlive`, else
  `null`. `refuseWhileRunning(hint)` throws, when `heldBy()` is not null,
  `new SpecrunError('locked', A run holds the lock of "<name>" (pid <pid>), [hint])`. Each command
  passes its current hint unchanged.
- **SWD-8** — `specrun review` and `specrun status <spec>` show `workspace.branch()`:
  `specrun/all` for a spec of `run --all`, also with `"worktree": false`.
- **SWD-9** (this task's part) — Each caller of `refuseWhileRunning` keeps exactly one smoke case
  asserting `code: 'locked'` (or the message) and its hint; status keeps its "running (pid N)"
  case.
- Side effect: `status --json` keeps its shape. The field `workspace` stays
  `'own' | 'shared' | 'checkout'` (the workspace kind).

## Read first

- `src/cli/cliDeps.ts` — `ActiveSpecFiles` / `activeSpecFiles` (lines 49–66) to delete
- `src/cli/commands/status.ts` — `ProjectOverview.workspace` (line 42), `runningPid` (line 81),
  `load` (line 86), the single-spec path (lines 206–238)
- `src/cli/commands/set.ts` — lines 44–54; `src/cli/commands/analyze.ts` — lines 97–108
- `src/cli/settle.ts` (line 45), `src/cli/afterRun.ts` (lines 18–26), `src/cli/reviewCommit.ts`
  (lines 27, 41), `src/cli/specInputs.ts` (lines 42, 85), `src/cli/commands/plan.ts` (line 104)
- `src/cli/commands/status.spec.ts` — the worktree case (around line 75) and "shows running (pid
  N)" (line 88)
- `src/cli/commands/set.spec.ts` (line 44) and `analyze.spec.ts` (line 85) — the refusal cases
  that stay as smoke cases
- The Spec workspace module from SW-2

## Changes

- Replace `activeSpecFiles(repoRoot, config, name)` with
  `specWorkspace({ repoRoot, config }, name)` in `settle.ts`, `afterRun.ts`, `reviewCommit.ts`,
  `specInputs.ts`, `commands/plan.ts`, `commands/analyze.ts`, `commands/set.ts`,
  `commands/status.ts`. Rename leftover "live copy" comments (e.g. `afterRun.ts` `openTasks`) to
  the Spec workspace term.
- Delete `ActiveSpecFiles` / `activeSpecFiles` from `src/cli/cliDeps.ts` and the imports it no
  longer needs.
- `set.ts` / `analyze.ts`: the inline `readLockPid` + `isProcessAlive` refusals become
  `refuseWhileRunning` with the current hints (`'stop it (Ctrl-C) before changing a status'`,
  `'stop it (Ctrl-C) before reindexing'`).
- `status.ts`: `runningPid` becomes the workspace's `heldBy()`. The branch comes from `branch()`.
  The overview type uses the module's `WorkspaceKind`.
- `status.spec.ts`: a case where the spec's checked-out log last ran on `specrun/all` with
  `"worktree": false`. The single-spec output shows `branch:   specrun/all`.

## Done when

- `grep -rn "activeSpecFiles\|ActiveSpecFiles" src` finds nothing.
- `grep -rn "readLockPid\|lockFile(" src/cli` finds nothing.
- The new status case passes. The set, analyze and status refusal/running cases pass unchanged.
  All other CLI cases pass unchanged.
- `npm run check` is green.
