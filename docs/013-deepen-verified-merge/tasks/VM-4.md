# VM-4 — close, close --all and unshelve merge through the module

Phase 2 · Needs: VM-2, VM-3 · Implements: VMD-5 (contract), VMD-7 (close-like), VMD-9, VMD-13 (close-like)

Move `closeSpec`, `closeAll` and `unshelveSpec` onto the verified merge module from VM-2. Turn
the Claude Code conflict session into a Resolver adapter that no longer commits. Delete
`mergeInto` and its helpers and the tests the module spec now covers.

## Decisions

- **VMD-7 (close-like)** — **close**: `ref = label = <spec branch>`, `target: pick(--into)`, `merge-commit`, keep with hint `the merge is kept and nothing is archived — fix and commit, then run <again> again`, `again: specrun close <spec>`, `byHand: merge it by hand (git merge <branch>), then run <again> again`, `tags: [spec]`, log `.specrun/logs/<spec>/close-verify.log`. **close --all**: the same with `specrun/all`, `again: specrun close --all`, every member tagged, log `…/all/close-verify.log`. **unshelve**: as close with its picked `into`. `ended: interrupted` → close / unshelve throw `SpecrunError('cancelled', 'verify wait interrupted — nothing merged')`. Progress lines stay (close's `progressLine`).
- **VMD-9** — `src/cli/claudeCodeResolver.ts` `claudeCodeResolver(repoRoot, config, deps): Resolver | null` — `null` when `!deps.interactive` (a conflict then aborts, as today); `by: 'a Claude Code session'`. `resolve` opens the launcher (VMD-10, no account name) and starts `claude` with `conflictPrompt` in `conflict.cwd`, fallback `merge by hand (git merge <branch>) and run <again> again`. It returns `resolved` when the session exits; claude-missing throws. `src/cli/conflictSession.ts` is deleted. `conflictPrompt` moves to `src/merge/conflictPrompt.ts`, takes the `MergeConflict` (checks included) and gets the UI/UX text: stage, don't commit.
- **VMD-5 (contract)** — resolvers only resolve. The module checks for markers and commits `Merge <label> into <into>` + `Conflicts resolved by <by>: <files>` + trailers. A resolver's own commit of exactly that merge is accepted; anything else is undone (`resetHard` to the HEAD before the merge).
- UI/UX (verbatim):
  - Progress line `resolve`: `conflicts in <files> — starting Claude Code to resolve them (exit it when the conflicts are resolved; specrun commits the merge)`.
  - Prompt, last steps:
    ```
    2. Make sure no conflict markers are left and stage the files.
    3. Run the checks and fix what fails: `npm run check`.
    4. Do not commit — specrun checks no markers are left, commits the merge, verifies and archives.
       Do not push and do not abort the merge.
    When you are done, tell me to exit. Exiting with conflict markers left aborts the merge.
    ```
    Step 3 only with checks (then step 4 becomes 3, as today).
- **VMD-13 (close-like)** — the merge / conflict / verify / lock / tag cases leave `closeSpec.spec.ts`, `closeAll.spec.ts` and `unshelveSpec.spec.ts`. Each keeps "merges then archives", its own refusals, and one red case asserting its keep hint. close keeps the CTD-13 interrupted case as its `ended` mapping.

## Read first

- `src/archive/closeSpec.ts` — `closeSpec`, `mergeInto`, `MergeTarget`, `CloseDeps` (`resolveConflicts`, `verifyLock`, `signal`), `CloseResult`
- `src/archive/closeAll.ts` — `closeAll`; `src/archive/unshelveSpec.ts` — the `mergeInto` call and the `targetBranch` use
- `src/cli/conflictSession.ts` (after VM-3) and `src/archive/conflictPrompt.ts`
- `src/cli/commands/close.ts` — `closeDepsOf`, `progressLine`; `src/cli/commands/unshelve.ts` — its close deps
- `src/archive/closeSpec.spec.ts`, `closeAll.spec.ts`, `unshelveSpec.spec.ts` — cases to delete or keep
- `src/cli/commands/close.spec.ts` / `unshelve.spec.ts` — conflict cases through the CLI (session fake must now not commit)

## Changes

- `closeSpec.ts`, `closeAll.ts`, `unshelveSpec.ts` call the module with VMD-7's inputs. `CloseDeps.resolveConflicts` becomes `resolver?: Resolver`. `MergeResult` / `CloseResult` follow the module's `merged` result (same fields). Delete `mergeInto`, `MergeTarget`, `tagMergePoint`, `acquireMergeVerifyLock` and the close-side `resolveMerge`; import `targetBranch` from the module.
- New `src/cli/claudeCodeResolver.ts`; delete `src/cli/conflictSession.ts`. Move `src/archive/conflictPrompt.ts` to `src/merge/conflictPrompt.ts` with the new text. `close.ts` / `unshelve.ts` pass `resolver` when not null.
- `progressLine` `resolve` text as above.
- Tests: delete the duplicated cases. CLI conflict cases use a launch fake that resolves and stages without committing, and assert the commit message (an expected change).
- `grep -rln "conflictSession\|archive/conflictPrompt" docs/features` → update `code:` / `tests:` there.

## Done when

- `grep -rn "mergeInto\|acquireMergeVerifyLock\|tagMergePoint" src` finds nothing.
- close / close --all / unshelve specs: merge then archive; a red verify keeps the merge with the keep hint and archives nothing; refusals unchanged.
- A CLI conflict case (real conflict, asserted) → the launcher was started, the merge commit has subject `Merge specrun/<spec> into main` and body `Conflicts resolved by a Claude Code session: <file>`, then archive.
- `specrun check` and `npm run check` are green.
