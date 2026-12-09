# SW-1 — run --all reports an existing custom spec branch

Phase 1 · Needs: — · Implements: SWD-7

`run --all` refuses specs that already have their own worktree or branch. Its check looks for the
branch `specrun/<name>` only, so a spec whose tasks.yaml sets `branch: feature/alpha` with that
branch already holding work goes unreported. Write the failing regression test first, then fix the
check.

## Decisions

- **SWD-7** — The first task writes a failing regression test for `ownWorkspaces` ignoring a
  custom `branch:` and then fixes it: the own-branch check uses the spec's tasks.yaml `branch`
  from the checkout, falling back to `specrun/<name>`. Refusal line: `<name>: own branch <branch>`.
  The refactor keeps the test green.
- Side effect: today the later check (`runAll.ts:273`, "tasks.yaml sets branch …") still refuses
  such a spec. The fix makes `ownWorkspaces` refuse first with `worktree-exists`, and makes
  `planAll` list the own-branch line in `conflicts` in addition to the key line.

## Read first

- `src/runner/runAll.ts` — `ownWorkspaces` (lines 97–112), its call in `runAll` (around line 232)
  and in `planAll` (around lines 370–400, which also collects `conflicts`)
- `src/runner/runAll.spec.ts` — the cases "refuses before anything runs when a spec has its own
  worktree or branch" (line 281), "refuses a spec that sets its own branch" (line 292) and the
  `planAll` case (line 304); the `addSpec` helper and its `branch` option
- `src/spec/loadSpec.ts` — `loadSpec(root, config, name)` returns `{ spec }` with the optional
  `spec.branch`

## Changes

- `src/runner/runAll.spec.ts`: add the regression cases first and watch them fail:
  - `runAll` with `addSpec('alpha', 'A', { branch: 'feature/alpha' })` and an existing branch
    `feature/alpha` rejects with `code: 'worktree-exists'` and details containing
    `'alpha: own branch feature/alpha'`; the shared worktree is not created;
  - `planAll` for the same setup lists `'alpha: own branch feature/alpha'` in `conflicts`.
- `src/runner/runAll.ts` `ownWorkspaces`: take `config`, read each spec's branch from the checkout
  (`loadSpec(repoRoot, config, name).spec.branch ?? specrun/<name>`) and check and report that
  branch. A spec that fails to load keeps failing as it does today.

## Done when

- The new cases fail before the fix and pass after it.
- The existing `runAll` / `planAll` cases pass unchanged. "refuses a spec that sets its own
  branch" has no existing `feature/alpha` branch, so it still ends in `spec-invalid`.
- `npm run check` is green.
