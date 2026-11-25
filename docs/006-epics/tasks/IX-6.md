# IX-6 — Regenerate a conflicted index when specrun merges

Phase 2 · Needs: IX-3 · Implements: IXD-12

Parallel specs each regenerate the index, so merging them can conflict in it. Such a conflict
needs no judgement: specrun regenerates the index from the merged tree. If the index was the
only conflicting file, specrun also concludes the merge without a session.

## Decisions

- **IXD-12** — Whenever specrun merges (close, close --all, unshelve, and the `run --all` base
  merge) and the merge stops with conflicts that include `indexFile`:
  - specrun regenerates the index from the merged tree and stages it;
  - if no other file conflicts, it concludes the merge itself (`git commit --no-edit`, no
    session);
  - otherwise the remaining files go to the conflict handling that exists today;
  - without a resolver, close or unshelve still aborts when any other file conflicts.
- The index text comes only from the generator of IX-3. Never pick a side of the conflict.

## Read first

- `src/archive/closeSpec.ts`:
  - `mergeInto` (around lines 161–230): `onConflict` is `abort` without `resolveConflicts`;
  - `resolveMerge` (below it): the checks after a resolution.
- `src/runner/runAll.ts` — the base merge into the shared branch (around lines 120–160) and its
  `resolveMerge` call
- `src/runner/resolveMerge.ts` — `resolveMerge` for run --all
- `src/git/git.ts` — `merge(…)` result shape (conflicts, kept), `addAll`, `commit`,
  `mergeInProgress`, `abortMerge`; add a narrow method if staging one path or concluding with
  `--no-edit` is missing
- `src/index/syncIndex.ts` (IX-3) — `writeIndex`
- `src/archive/closeSpec.spec.ts` — real-git conflict test pattern
- `src/archive/conflictPrompt.ts` — the session prompt; it receives only the remaining conflicts

## Changes

- New helper, e.g. `src/index/resolveIndexConflict.ts`:
  - signature `resolveIndexConflict(cwd, config, git, conflicts): Promise<string[]>`;
  - if `indexFile` (repo-relative, `/`-separated) is among `conflicts`: `writeIndex(cwd, config)`,
    then stage it;
  - returns the conflicts left over;
  - when none are left, it concludes the merge with `--no-edit` (the merge commit message git
    prepared).
- `mergeInto`:
  - always merges with `keep`;
  - calls the helper on conflicts;
  - leftover conflicts with no resolver → abort the merge and throw the existing "failed
    (aborted)" error, listing the leftover files;
  - leftover conflicts with a resolver → the existing `resolveMerge` with only the leftover
    files;
  - none left → continue as after a resolved merge: the merge counts as a merge commit, and the
    configured check runs.
- `runAll.ts` base merge: call the helper before `resolveMerge`; nothing left → skip the
  session.

## Done when

- `closeSpec.spec.ts`: a branch and the target both changed adjacent index lines.
  - The close merges without calling `resolveConflicts`.
  - The merged index equals freshly generated text.
  - The check runs.
- `closeSpec.spec.ts`, index plus another file in conflict:
  - with a resolver, it receives only the other file;
  - without one, the merge is aborted and the checkout is unchanged.
- `runAll.spec.ts`: an index-only base conflict needs no session.
- Existing conflict cases in `closeSpec.spec.ts`, `unshelveSpec.spec.ts`, `closeAll.spec.ts` and
  `runAll.spec.ts` pass unchanged.
