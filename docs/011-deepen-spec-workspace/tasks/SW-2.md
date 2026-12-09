# SW-2 — The Spec workspace module

Phase 1 · Needs: SW-1 · Implements: SWD-1, SWD-2, SWD-3, SWD-4, SWD-5, SWD-6, SWD-9

Create `src/workspace/specWorkspace.ts`, the one module that answers where a spec's workspace is,
which branch and events file it has, whether a live run holds it, and which locks a run takes.
Move `src/git/workspace.ts` into it and adapt that file's importers just enough to compile. The
deeper rewrites of the callers are separate tasks.

## Decisions

- **SWD-1** — The module is the **Spec workspace**: `src/workspace/specWorkspace.ts` +
  `specWorkspace.spec.ts`. It absorbs `src/git/workspace.ts` (deleted, with its spec) and
  `ActiveSpecFiles` / `activeSpecFiles` from `src/cli/cliDeps.ts` (deleted). `src/git/` keeps git
  and worktree commands (`worktreePath` stays in `git/worktree.ts`); `src/runner/lock.ts` keeps
  the lock-file mechanics (`Lock`, `lockFile`, `readLockPid`, `isProcessAlive`, `acquireLock`). No
  module outside `src/cli/` imports `src/cli/` for workspace knowledge. The words "live copy" and
  "active spec files" no longer appear in code identifiers or comments.
- **SWD-2** — Exports: `SHARED_ID = '.all'`, `SHARED_BRANCH = 'specrun/all'`,
  `CHECKOUT_LOCK = '.checkout'` (moved from `runSpec.ts`);
  `interface WorkspaceDeps { repoRoot: string; config: Config; isAlive?: (pid: number) => boolean }`
  (default `isProcessAlive`); `type WorkspaceKind = 'own' | 'shared' | 'checkout'`;
  `specWorkspace(deps, spec): SpecWorkspace`; `sharedWorkspace(deps): SharedWorkspace`;
  `specBranch(name, spec: { branch?: string }): string`; `sharedWorktreePath(repoRoot)`;
  `ranShared(root, config, spec)`;
  `acquireRunLocks(deps: WorkspaceDeps & { pid?: number }, run: { specs: readonly string[]; shared: boolean }): Lock`.
  `SpecWorkspace` = `{ name, kind, path, worktree: string | null, shared: boolean, eventsFile, branch(): string, heldBy(): number | null, refuseWhileRunning(hint: string): void }`.
  `SharedWorkspace` = `{ path, worktree: string | null, branch: typeof SHARED_BRANCH, heldBy(), refuseWhileRunning(hint) }`.
  Explicit return types; plain objects, no classes.
- **SWD-3** — Location rule unchanged from today's `specWorkspace`: own worktree
  (`worktreePath(repoRoot, spec)`) exists → `own`; the shared worktree holds the spec's tasks.yaml
  and its log there last ran on `SHARED_BRANCH` → `shared`; else `checkout` at `repoRoot`. `path`
  is the root the spec is read from; `worktree` is `path` unless `kind === 'checkout'`, then
  `null`. `shared` is today's `runsShared`: with worktrees `kind === 'shared'`, without
  (`"worktree": false`) whether the checked-out log last ran on `SHARED_BRANCH`.
  `eventsFile = join(specDir(path, config, name), EVENTS_FILE)`. `sharedWorkspace`: `worktree` =
  the shared worktree path when it exists, else `null`; `path = worktree ?? repoRoot`.
- **SWD-4** — `specBranch(name, spec) = spec.branch ?? specrun/<name>`, the spec's own branch.
  `workspace.branch()` = `SHARED_BRANCH` when `shared`, else
  `specBranch(name, loadSpec(path, config, name).spec)`, read on each call. Building a workspace
  never reads tasks.yaml.
- **SWD-5** — `heldBy()` = `readLockPid(lockFile(repoRoot, name))` when that pid `isAlive`, else
  `null` (`name` is the spec, `SHARED_ID` for the shared workspace). `refuseWhileRunning(hint)`
  throws, when `heldBy()` is not null,
  `new SpecrunError('locked', A run holds the lock of "<name>" (pid <pid>), [hint])`.
- **SWD-6** — `acquireRunLocks` takes, in this order: every spec of `specs`, `SHARED_ID` when
  `shared`, `CHECKOUT_LOCK` when `!config.worktree`; pid `deps.pid ?? process.pid`, each through
  `acquireLock(lockFile(…))`. On a failure it releases the ones taken (reverse order) and
  rethrows. It returns one `Lock` whose `release()` releases all in reverse order.
- **SWD-9** (this task's part) — The module's spec covers location, `shared`, branch (default,
  custom, shared), events file, `heldBy` / `refuseWhileRunning` (temp dir + lock file + injected
  `isAlive`) and `acquireRunLocks` (order, rollback on failure, one release).
  `src/git/workspace.spec.ts` merges into it and is deleted.

## Read first

- `src/git/workspace.ts` + `src/git/workspace.spec.ts` — the code and cases that move
- `src/cli/cliDeps.ts` — `ActiveSpecFiles` / `activeSpecFiles` (lines 49–66), the shape the new
  `SpecWorkspace` replaces
- `src/runner/lock.ts` — `lockFile`, `readLockPid`, `acquireLock`, `isProcessAlive`, `Lock`
- `src/runner/runSpec.ts` — `CHECKOUT_LOCK` (line 195) and the lock/branch block (lines 285–296)
- `src/runner/improveRun.ts` — `takeLocks` (lines 145–162), the rollback pattern to copy
- `src/runner/lock.spec.ts` — pattern for lock-file tests with an injected `isAlive`
- Importers of `src/git/workspace.ts` to adapt:
  `grep -rn "git/workspace.js" src` (shelveSpec, closeSpec, closeAll, runAll, improveRun,
  runSpec, cliDeps, plan/specFolder, cli/runExecutor, cli/commands/run, cli/commands/status)

## Changes

- New `src/workspace/specWorkspace.ts` with the SWD-2 interface. Move the code of
  `src/git/workspace.ts` in (`lastRunBranch` may stay module-private). Comments explain why, in
  the Spec workspace terms of SWD-1.
- New `src/workspace/specWorkspace.spec.ts`: the four cases of `src/git/workspace.spec.ts`
  adapted, plus cases for `specBranch` (default and custom), `branch()` (own, custom, `shared` →
  `specrun/all`, also with `"worktree": false`), `branch()` reading lazily (building a workspace
  of a spec with a broken tasks.yaml doesn't throw), `eventsFile`, `sharedWorkspace` with and
  without the worktree, `heldBy` (no lock → null, dead pid → null, live pid → pid; also for the
  shared workspace), `refuseWhileRunning` (throws `code: 'locked'` with the message and the
  given hint as its only detail; passes without a live holder) and `acquireRunLocks` (lock files
  in order: specs, `.all`, `.checkout`; a held lock makes it throw and leaves no lock file of
  this call behind; `release()` removes all).
- Delete `src/git/workspace.ts` and `src/git/workspace.spec.ts`.
- `CHECKOUT_LOCK` moves into the module: delete it from `runSpec.ts` and import it from the
  module in `runSpec.ts`, `runAll.ts`, `improveRun.ts`.
- Adapt every importer of `src/git/workspace.ts` minimally: constants and `sharedWorktreePath` /
  `ranShared` from the new module; `runsShared(repoRoot, config, spec)` becomes
  `specWorkspace({ repoRoot, config }, spec).shared`; `specWorkspace(repoRoot, config, spec)`
  becomes `specWorkspace({ repoRoot, config }, spec)`. `activeSpecFiles` in `cliDeps.ts` stays
  for now, built on the new `specWorkspace` (SW-4 deletes it).

## Done when

- `src/workspace/specWorkspace.spec.ts` has the cases above; all pass.
- `grep -rn "git/workspace" src` finds nothing; `src/git/workspace*.ts` are gone.
- All existing tests pass unchanged except the expected changes: imports of the moved names.
- `npm run check` is green (it runs `specrun check`, which flags the stale `code:` path in
  `docs/features/run/workspace.md`; update its `code:` / `tests:` entries from
  `src/git/workspace*.ts` to `src/workspace/specWorkspace*.ts` here).
