# VM-2 — The verified merge module

Phase 1 · Needs: VM-1 · Implements: VMD-1, VMD-2, VMD-3, VMD-4, VMD-5, VMD-6, VMD-11 (helper)

Build `src/merge/verifiedMerge.ts`, the one place that merges a branch for close, close --all,
unshelve and run --all, plus the Resolver port and the verify-lock helper. No caller moves yet
(VM-4, VM-5); `mergeInto` and `mergeBase` stay until then.

## Decisions

- **VMD-1** — `src/merge/verifiedMerge.ts` + `verifiedMerge.spec.ts`; `src/merge/resolver.ts` holds the port. `verifiedMerge(input: VerifiedMergeInput, deps: { config: Config; run: ProcessRunner }): Promise<VerifiedMergeResult>`. `VerifiedMergeInput = { cwd; ref: string (what git merges, a branch or sha); label: string (how messages name it); target: { kind: 'current' } | { kind: 'pick'; into: string | undefined }; mode: 'merge-commit' | 'fast-forward'; projects: ProjectScope; onRed: { kind: 'keep' | 'undo'; hint: string }; again: string (the command that resumes); byHand: string (hint line of an aborted merge); resolver: Resolver | null; verifyLock: VerifyLock | undefined; signal?: AbortSignal; tags: readonly string[]; logFile: string; onProgress?: (step: MergeStep) => void }`. `MergeStep` = close's `CloseStep` variants except `archive`, with `branch` = the label: `merge {branch, into, commits}`, `resolve {branch, into, conflicts}`, `verify {steps}`, `verify-wait {pid}`, `verify-unlocked {message}`, `verify-step {finished}`; `CloseStep = MergeStep | archive`. `VerifiedMergeResult = { kind: 'merged'; branch; into; merge: 'already' | 'fast-forward' | 'merge-commit'; commits; resolved: string[]; verify: VerifyResult | null; tags: SpecTag[] } | { kind: 'ended'; how: 'interrupted' | 'stopped' | 'weekly' }`. `targetBranch`, `SpecTag` and the tagging move here. Plain functions, explicit return types.
- **VMD-2** — `pick`: `targetBranch(into, current, ref, exists)` as today, refuse `Cannot merge <ref> into itself` and `Branch <into> does not exist`, switch to it when it is not the current branch. `current`: the checked-out branch of `cwd`, no switch. `before` = HEAD after the switch. `commits = countCommits('HEAD', ref)`; 0 → `merge: 'already'` (tags still set). `merge-commit` → `git merge --no-ff` (TGD-1); `fast-forward` → `--ff-only` when HEAD is an ancestor of `ref`, else `merge`.
- **VMD-3** — One rule (TGD-2): when HEAD is an ancestor of `ref` before the merge, the result's tree is one the ref already had, so there is no verify and no lock. Otherwise the module takes the verify lock **before** the merge through the VMD-11 helper (`onWait` → `verify-wait`, `onWarning` → `verify-unlocked`). An abort of that wait returns `{ kind: 'ended', how: 'interrupted' }` with nothing changed (HEAD, index and tree as before, no `MERGE_HEAD`). After the merge: `verify {steps}`, `runVerify` with `finalVerifySteps(config, projects)` in `cwd`, log `logFile`, `onStep` → `verify-step`. The lock is released after the verify, or in `finally` on any earlier end.
- **VMD-4** — Merge with `onConflict: 'keep'`. Failed and not kept → `git-failed` `Merging <label> into <into> failed (aborted)` + the last 10 lines of git's error + `byHand`. Conflicts → `resolveIndexConflict` first; nothing left and the merge still in progress → `concludeMerge()` (git's message, as today). Something left and `resolver === null` → undo, `git-failed` `Merging <label> into <into> failed (aborted)` + `conflicted: <files>` + `byHand`. Something left with a resolver → `resolve {branch, into, conflicts}` progress, then VMD-5. (`resolveIndexConflict` stops concluding in VM-5; the module works either way.)
- **VMD-5** — `Resolver = { by: string; resolve(conflict: MergeConflict): Promise<ResolverOutcome> }`, `MergeConflict = { cwd; branch: label; into; conflicts: string[]; again; checks: string[] (commands of finalVerifySteps(config, projects)) }`, `ResolverOutcome = { kind: 'resolved' } | { kind: 'failed'; reason: string } | { kind: 'ended'; how: 'stopped' | 'weekly' | 'interrupted' }`. Resolvers only resolve the given files. After `resolved` the module checks: markers (`^(<{7}|>{7})( |$)` multiline) in a conflicted file that exists → fail `conflict markers left in <files>`. Merge still in progress → `addAll` + `commit({ subject: 'Merge <label> into <into>', body: 'Conflicts resolved by <by>: <files>', trailers: config.commitTrailers })`. Not in progress, but HEAD is a merge commit whose first parent is `before` and second parent is `ref`'s commit → accepted: changes left are staged and amended into it (`git commit --amend --no-edit`). Otherwise → fail `the merge is no longer in progress`. Fail or `failed` → undo, `git-failed` `The conflicts merging <label> into <into> were not resolved (aborted)` + `conflicted: <files>` + the reason + `byHand`. `ended` → undo, return `{ kind: 'ended', how }`. A resolver that throws → undo, rethrow. **Undo** = `resetHard(before)`.
- **VMD-6** — `onRed.kind === 'keep'` → the merge stays, `spec-invalid` `Verify failed after merging <label> into <into>` + summary lines + `onRed.hint`. `'undo'` → undo, `git-failed` `Verify failed after merging <label> into <into> (merge undone)` + summary lines + `onRed.hint`. No tags on red. Green or no verify → tags `spec/<spec>` for `tags` on the merge point when `config.tagOnClose` (TGD-3/4/5, as today).
- **VMD-11 (helper)** — `src/verify/verifyLock.ts` `holdVerifyLock(lock: VerifyLock | undefined, wait: VerifyLockWait): Promise<Lock>` (no lock → a lock that releases nothing; an abort rejects with the `AbortError`). `runVerify` keeps its `lock` option until VM-6; pass the held lock as `lock: () => Promise.resolve(held)`.
- Q1 / Q2: specrun's commit message after a resolver; a resolver's own commit of exactly that merge is accepted.

## Read first

- `src/archive/closeSpec.ts` — `mergeInto`, `targetBranch`, `tagMergePoint`, `acquireMergeVerifyLock`, `resolveMerge`, `MergeConflict`, `CloseStep`, `MergeResult`, `SpecTag`
- `src/runner/runAll.ts` — `mergeBase` (fast-forward, undo with `resetHard`, the lock order from VM-1)
- `src/runner/resolveMerge.ts` (or where 012 moved its settle checks) — `MARKER`, `hasMarkers`, the commit
- `src/index/resolveIndexConflict.ts` — return value, `concludeMerge`
- `src/git/git.ts` — `merge`, `MERGE_MODE_ARGS`, `mergeInProgress`, `resetHard`, `mergePoint`, `concludeMerge`, `commit`; add `amend()`
- `src/verify/verify.ts` (`runVerify`, `finalVerifySteps`) and `src/verify/verifyLock.ts`
- `src/archive/closeSpec.spec.ts` — temp-repo setup, the conflict-resolver, CTD-13 and tag cases: patterns to copy
- `src/verify/verifyLock.spec.ts` — a held lock of another pid with fake clock / `isAlive`

## Changes

- New `src/merge/resolver.ts` (`Resolver`, `MergeConflict`, `ResolverOutcome`) and `src/merge/verifiedMerge.ts` (VMD-1 … VMD-6), with `targetBranch`, the tagging and `SpecTag` written there. The old copies in `closeSpec.ts` are deleted in VM-4. Until then, re-export nothing.
- `src/git/git.ts`: `amend(): Promise<string>` (`git commit -q --amend --no-edit`, returns HEAD) + a case in `git.spec.ts`.
- `src/verify/verifyLock.ts`: `holdVerifyLock` + cases in `verifyLock.spec.ts`.

## Done when

- `verifiedMerge.spec.ts` covers: target `pick` (default, `--into`, into itself, missing) and `current`; already merged; fast-forward vs merge commit; no verify and no lock for a tip tree; lock taken before the merge and an abort → `ended interrupted`, repo untouched; red keep / undo with codes and hints; index-only conflict regenerated without a resolver; conflict without resolver → aborted error; resolver `resolved` → commit subject, body and trailers; markers left → undone; resolver committed the right merge → accepted, leftover change amended; resolver committed something else / merge gone → undone; resolver `failed`, `ended` and throwing → undone (HEAD = before, no `MERGE_HEAD`); tags set and moved, none with `tagOnClose: false` or on red.
- Every conflict case asserts the conflict happened (the fake resolver was called with the expected files).
- Existing tests pass unchanged; `npm run check` is green.
