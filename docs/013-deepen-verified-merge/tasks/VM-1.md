# VM-1 — run --all waits for the verify lock before merging the base

Phase 1 · Needs: — · Implements: VMD-12

`run --all` merges the base into `specrun/all` first and only then waits for the machine verify
lock, inside `runVerify`. An abort during that wait throws past the `resetHard`, so the merge
stays in the shared worktree. Write the failing regression test first, then fix it by taking the
lock before the merge, as close already does (CTD-13).

## Decisions

- **VMD-12** — VM-1 writes a failing regression test in `runAll.spec.ts`: a real merge of the
  base (not a fast-forward) while another pid holds the verify lock, then the signal aborts during
  the wait. Expected: shared worktree HEAD unchanged, no `MERGE_HEAD`, `git status --porcelain`
  empty, exit 130, every spec `not-run`. Then the fix in `mergeBase`: wait for the lock before the
  merge. The refactor keeps the test green.
- **VMD-3 (excerpt)** — when HEAD is an ancestor of the merged ref before the merge, there is no
  verify and no lock. Otherwise the verify lock is taken **before** the merge. An abort of that
  wait leaves nothing changed. The lock is released after the verify, or in `finally` on any
  earlier end.
- Q3: run --all ends like an interrupted merge session: exit 130, every spec "not run".
- Side effect: the wait line `merge verify waits for another specrun verify (pid <n>) …` now
  comes before `merging <n> commit(s) of <base> into specrun/all`.

## Read first

- `src/runner/runAll.ts` — `mergeBase`, `lockOption`, and how `runAll` maps the merge session's
  `interrupted` end (from 012) to exit 130 and `not-run` summaries
- `src/archive/closeSpec.ts` — `acquireMergeVerifyLock` and its use in `mergeInto`: the pattern
  (lock before the merge, the held lock passed to `runVerify`, released in `finally`)
- `src/verify/verify.ts` — `runVerify` (`lock` option)
- `src/verify/verifyLock.ts` — `createVerifyLock`, `VerifyLockWait`
- `src/archive/closeSpec.spec.ts` — the case "ends without a merge when the wait for the verify
  lock is aborted (CTD-13)": how a held lock and an abort are set up
- `src/runner/runAll.spec.ts` — the merge cases (`merges specs committed on the base …`) to
  extend

## Changes

- `runAll.spec.ts`: the regression test of VMD-12. Write it first and see it fail.
- `runAll.ts` `mergeBase`: when not a fast-forward, wait for the verify lock (same `onWait` /
  `onWarning` log lines as `lockOption`) before `git.merge`. Pass the held lock to `runVerify`,
  and release it in `finally` if the verify never took it over. An abort of the wait ends the run
  as `interrupted` (exit 130, every spec `not-run`) with nothing merged. Leave the rest of
  `mergeBase` as it is; VM-5 replaces it.

## Done when

- The new test passes and failed before the fix.
- Existing `runAll.spec.ts` and `closeSpec.spec.ts` cases pass unchanged.
- `npm run check` is green.
