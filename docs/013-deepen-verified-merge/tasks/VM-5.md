# VM-5 — run --all merges through the module with the SDK resolver

Phase 2 · Needs: VM-2 · Implements: VMD-7 (run --all), VMD-8, VMD-4 (index), VMD-13 (run --all)

Replace `runAll.mergeBase` with a call to the verified merge module from VM-2. Turn
`src/runner/resolveMerge.ts` into the SDK Resolver adapter on the session driver's merge scope.
Write the merge-session log after the merge settles. Make `resolveIndexConflict` stop concluding
merges.

## Decisions

- **VMD-7 (run --all)** — `ref = baseSha`, `label = <base>`, `target: current`, `fast-forward`, undo with hint `fix it on <base>, or merge by hand in <where>`, `again: specrun run --all`, `byHand: merge it by hand in <where> (git merge <sha7>), then run again`, `tags: []`, log `.specrun/logs/all/merge-verify.log`. It keeps the dirty-worktree refusal before the merge when there are base commits. `ended` → DSD-11's run ends: `interrupted` exit 130, `stopped` exit 0 `stopped on request`, `weekly` exit 75 with its message; every spec `not-run`. Progress lines stay: `merging <n> commit(s) of <base> into specrun/all`, `conflicts in <files> — a session resolves them`, `merge verify waits for another specrun verify (pid <n>) …`, `merge verify: <message>`.
- **VMD-8** — `src/merge/sdkResolver.ts` `createSdkResolver(deps: { driver; config; log }): Resolver` with `by: 'a specrun session'`. It replaces `src/runner/resolveMerge.ts` (deleted). It drives scope `merge` (conflicts), model `models.strong`, prompt `mergeConflictPrompt(branch, into, conflicts, checks)`, a fresh entry, `verifyCommands` = checks. `settle` accepts the closing `complete_task` (`done`) without checks. Drive results: `settled` → `resolved`, `failed` → `failed(cause.reason)`, `stopped` / `weekly` / `interrupted` → `ended`. `run --all` creates the merge-session log buffer (DSD-10), passes its `log`, and writes and commits the buffered events after `verifiedMerge` returns or throws, so the merge commit holds no run-log changes.
- **VMD-4 (index)** — `resolveIndexConflict` no longer concludes the merge; it stages the regenerated indexes and returns what is left. The module concludes when nothing is left.
- **VMD-13 (run --all)** — the merge / conflict / verify / lock cases leave `runAll.spec.ts`. It keeps "merges then runs", the `ended` mapping (stop / weekly / interrupted), one red case asserting undo and its hint, and VM-1's regression test (green, unchanged).
- ADR `session-driver`: a merge session never resets HEAD; the module decides HEAD after it.
- Side effect: the old settle checks of 012 (DSD-11: markers, merge in progress, commit) now live in the module. Add a one-line note under DSD-11 in `docs/012-deepen-session-runner/README.md` (or its archived copy under `docs/archive/`): "Settle checks and the merge commit moved to the verified merge (013, VMD-5)."

## Read first

- `src/runner/runAll.ts` — `mergeBase` (after VM-1), the merge-session log buffer and its flush (from 012 DS-6), the `ended` mapping
- `src/runner/resolveMerge.ts` — the drive call and settle (whole file)
- `src/index/resolveIndexConflict.ts` + `resolveIndexConflict.spec.ts`
- `src/runner/runAll.spec.ts` — merge, conflict and index-only cases
- `src/session/followUps.ts` — `mergeConflictPrompt`

## Changes

- `runAll.ts`: `mergeBase` shrinks to the dirty refusal plus one `verifiedMerge` call (VMD-7). Move the log-buffer flush after it, in a `finally`. Delete `lockOption`.
- New `src/merge/sdkResolver.ts` (+ a short `sdkResolver.spec.ts` with the driver's test fake or a fake session: result mapping, settle accepts `complete_task`); delete `src/runner/resolveMerge.ts`.
- `resolveIndexConflict.ts`: drop the `concludeMerge` call and its `Pick`; its spec's "concludes" assertion becomes "leaves the merge to conclude" (an expected change).
- `grep -rln "resolveMerge" docs/features` → update `code:` / `tests:` there.

## Done when

- `runAll.spec.ts` (real conflict, asserted): a resolved merge → merge commit `Merge main into specrun/all` with body `Conflicts resolved by a specrun session: <file>` and trailers, containing no `events.jsonl` change; the log commit comes after it. Stop / weekly / interrupted during the merge → exit 0 / 75 / 130, merge undone, every spec `not-run`. Red → merge undone with the hint. VM-1's test is green.
- `grep -rn "lockOption\|runner/resolveMerge" src` finds nothing.
- `specrun check` and `npm run check` are green.
