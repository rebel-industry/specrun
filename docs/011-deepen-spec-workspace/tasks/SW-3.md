# SW-3 — Runner, review and check read the Spec workspace

Phase 1 · Needs: SW-2 · Implements: SWD-1, SWD-4, SWD-8

The runner, review and check modules still import `activeSpecFiles` from `src/cli/cliDeps.ts`,
so their dependency points into `cli/`. Move them to the Spec workspace module from SW-2. The
review also starts showing the right branch for a spec of `run --all`.

## Decisions

- **SWD-1** — […] No module outside `src/cli/` imports `src/cli/` for workspace knowledge. The
  words "live copy" and "active spec files" no longer appear in code identifiers or comments.
- **SWD-4** — `specBranch(name, spec) = spec.branch ?? specrun/<name>`, the spec's own branch.
  `workspace.branch()` = `SHARED_BRANCH` when `shared`, else
  `specBranch(name, loadSpec(path, config, name).spec)`, read on each call. Every branch
  derivation in `src/` (outside specs) goes through these two.
- **SWD-8** — `specrun review` (review context) and `specrun status <spec>` show
  `workspace.branch()`: `specrun/all` for a spec of `run --all`, also with `"worktree": false`.
  (This task: the review context. SW-4 does status.)
- Side effect: today `reviewContext.ts:325` shows `specrun/<name>` for a shared spec. That branch
  doesn't exist, so `merged` is `null`. After the change the review shows `specrun/all` and
  whether it is merged into HEAD.

## Read first

- `src/review/reviewContext.ts` — `gatherReviewContext` (lines 306–360): `activeSpecFiles`, the
  branch at line 325, and `merged` at line 360
- `src/review/reviewContext.spec.ts` — the proposed-ADR cases (lines 129–168) as the pattern for a
  spec with a worktree
- `src/review/markReviewed.ts` — line 57 (`eventsFile`)
- `src/check/repoCheck.ts` — line 68 (`base`)
- `src/runner/runnableSpecs.ts` — lines 18–30 (`base`, `eventsFile`)
- The Spec workspace module from SW-2 (its notes name the file and API)

## Changes

- `src/runner/runnableSpecs.ts`, `src/review/markReviewed.ts`, `src/check/repoCheck.ts`,
  `src/review/reviewContext.ts`: replace `activeSpecFiles(repoRoot, config, name)` with the
  module's `specWorkspace({ repoRoot, config }, name)`. `base` becomes the workspace path and
  `worktree` / `eventsFile` keep their meaning. Drop the `cli/cliDeps.js` import.
- `reviewContext.ts`: the branch comes from the workspace's branch function, not
  `spec.branch ?? specrun/<name>`.
- `src/review/reviewContext.spec.ts`: a case for a spec whose log in the shared worktree last ran
  on `specrun/all`. Its review context names the branch `specrun/all`, and `merged` reflects that
  branch: `null` when it doesn't exist, otherwise whether it is an ancestor of HEAD. Use real git
  if branch existence matters, as the existing cases do.

## Done when

- `grep -rn "cli/cliDeps" src/runner src/review src/check` finds nothing.
- The new review case passes; the existing review, check and runner cases pass unchanged.
- `npm run check` is green.
