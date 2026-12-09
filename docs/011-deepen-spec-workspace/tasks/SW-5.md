# SW-5 — Archive commands use the Spec workspace

Phase 1 · Needs: SW-2 · Implements: SWD-3, SWD-4, SWD-5, SWD-9

`archive`, `shelve`, `close`, `close --all` and `unshelve` each check the run lock, find the
worktree and build the default branch by hand. Move them to the Spec workspace from SW-2:
`refuseWhileRunning`, the workspace's location and its branch.

## Decisions

- **SWD-3** — Own worktree (`worktreePath(repoRoot, spec)`) exists → `own`; the shared worktree
  holds the spec's tasks.yaml and its log there last ran on `SHARED_BRANCH` → `shared`; else
  `checkout` at `repoRoot`. `path` is the root the spec is read from; `worktree` is `path` unless
  `kind === 'checkout'`, then `null`. `sharedWorkspace`: `worktree` = the shared worktree path
  when it exists, else `null`; `path = worktree ?? repoRoot`.
- **SWD-4** — `specBranch(name, spec) = spec.branch ?? specrun/<name>`. `workspace.branch()` =
  `SHARED_BRANCH` when `shared`, else `specBranch(name, loadSpec(path, config, name).spec)`. Every
  branch derivation in `src/` (outside specs) goes through these two.
- **SWD-5** — `heldBy()` = `readLockPid(lockFile(repoRoot, name))` when that pid `isAlive`, else
  `null` (`name` is the spec, `SHARED_ID` for the shared workspace). `refuseWhileRunning(hint)`
  throws `new SpecrunError('locked', A run holds the lock of "<name>" (pid <pid>), [hint])`. Each
  command passes its current hint unchanged.
- **SWD-9** (this task's part) — Each caller of `refuseWhileRunning` keeps exactly one smoke case
  asserting `code: 'locked'` and its hint (archive, shelve, close, close --all, unshelve; added
  where missing).
- Side effects: shelve and close already refuse a shared spec before they look for its worktree,
  so the workspace they see is `own` or `checkout`. Keep that order. `archive` and `unshelve`
  check only the spec's **own** worktree. A spec of the shared worktree must not count as
  "worktree exists", so test `kind === 'own'`, not `worktree !== null`. Pass the commands' `deps`
  as `WorkspaceDeps`; they already carry `repoRoot`, `config` and the injected `isAlive`.

## Read first

- `src/archive/archiveSpec.ts` — the lock check (line 303), `mergedWorktree` (lines 104–106)
- `src/archive/shelveSpec.ts` — lines 68–85 (lock, shared refusal, worktree, branch)
- `src/archive/closeSpec.ts` — `locateClosable` (lines 127–160)
- `src/archive/unshelveSpec.ts` — the lock check (line 239), the worktree check (lines 257–262)
- `src/archive/closeAll.ts` — `locateMembers` (lines 45–75)
- `src/archive/archiveSpec.spec.ts` — "refuses while a run holds the lock" (line 376), the smoke
  case to copy into the other specs' files
- `src/archive/{shelveSpec,closeSpec,closeAll,unshelveSpec}.spec.ts` — their deps helpers
- The Spec workspace module from SW-2

## Changes

- Each command: the inline `readLockPid` + `deps.isAlive` block becomes `refuseWhileRunning`
  with its current hint. `closeAll` refuses through the shared workspace and every spec's
  workspace, in today's order (`.all` first).
- `shelveSpec.ts` / `closeSpec.ts`: the worktree, the root (`live` / `base`) and the branch come
  from the workspace (`worktree`, `path`, `branch()`). The comment "The live copy (SRD-4)" uses
  the Spec workspace term. `ClosableSpec` keeps its fields.
- `archiveSpec.ts` `mergedWorktree` and `unshelveSpec.ts`: the own worktree comes from the
  workspace (`kind === 'own'`, `path`) instead of `worktreePath` + `existsSync`.
- `closeAll.ts`: the shared worktree and root come from `sharedWorkspace`.
- Specs: add one "refuses while a run holds the lock" smoke case to the shelve, close, close
  --all and unshelve spec files (lock file with a pid, `isAlive: () => true`, expect
  `code: 'locked'` and the hint). Keep archive's case as is.

## Done when

- `grep -rn 'readLockPid\|lockFile(\|worktreePath\|specrun/\${' src/archive` finds nothing
  (`existsSync` stays where it checks other paths).
- The four new smoke cases pass; all existing archive cases pass unchanged.
- `npm run check` is green.
