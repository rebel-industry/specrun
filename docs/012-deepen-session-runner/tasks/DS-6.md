# DS-6 — The merge session of run --all runs through the driver

Phase 2 · Needs: DS-4 · Implements: DSD-10, DSD-11, DSD-16

`run --all` resolves merge conflicts with one session on the first account: no pause check, no
waits, no retries, no events. Move `resolveMerge` onto the session driver (scope `merge`). Its
events are buffered and written to the spec logs after the merge; a stop or the weekly limit
ends `run --all` like it would during a spec. The dashboard shows the merge session in the
improve session's panel.

## Decisions

- **DSD-10** — The merge drive's `log` buffers: each event is stamped (`completeEvent` with one
  `runId` per merge, the clock's time) and forwarded to the reporter at once, and kept in memory.
  When the merge drive returns (any result, also before a throw), the buffered events are
  appended — with that `runId` — to the log of every spec of the run whose folder holds
  `tasks.yaml` in the shared worktree, and those `events.jsonl` files are committed in one commit
  `chore(specrun): run --all merge session log` (`config.commitTrailers`); nothing to append → no
  commit. The merge commit contains no run-log changes.
- **DSD-11** — `resolveMerge` drives scope `merge` (model `models.strong`, prompt
  `mergeConflictPrompt`, fresh entry) and settles the closing `complete_task` with today's
  checks: markers left → `fail('conflict markers left in <files>')`, merge no longer in progress
  → `fail('the merge is no longer in progress')`, else `done`; then it stages and commits the
  merge as today. Result `{ kind: 'committed'; commit } | { kind: 'failed'; reason } | { kind:
'stopped' } | { kind: 'weekly' } | { kind: 'interrupted' }`; every kind but `committed` aborts
  the merge. `run --all`: `failed` → today's `SpecrunError` (`The conflicts merging <base> into
specrun/all were not resolved (aborted)` + `conflicted: …`, the reason, the by-hand hint), exit
  1; `stopped` → exit 0, message `stopped on request`, every spec `not-run`; `weekly` → exit 75,
  message `weekly usage left below the minimum` (`… on every account` with several accounts),
  every spec `not-run`; `interrupted` → exit 130, every spec `not-run`.
- **DSD-16** — `RunPhase` gains `{ kind: 'merge'; conflicts: string[] }`; event line `merge ·
resolving conflicts in <files>`; phase label `merge`. The dashboard's improve panel becomes
  the side-session panel (`DashboardView.improve` → `sideSession`, `ImproveView` →
  `SideSessionView`, `ImproveLine` follows) shown for the improve and the merge session (label
  `resolving conflicts in <files>` for merge), fed by `IMPROVE_ACTIVITY` / `MERGE_ACTIVITY`
  updates; cleared by the next other phase, `improve.finished` or `run.finished`.
- **DSD-3 (merge)** — stop/abort abort the segment; HEAD is never checked or reset (a soft reset
  would lose `MERGE_HEAD`); transcript `<…>/all/merge/<id>-<segment>.jsonl.gz`.
- Q1: buffered, reporter live, one log commit. Q3: a stop / weekly ends like during a spec.
- Side effects: the buffer is written after `abortMerge` / the merge commit, so the tree is
  clean or committed when the log commit runs. A spec folder that arrives with the merge gets
  the events too; one missing in the shared worktree is skipped. `verifyCommands` for analytics
  are the merge prompt's checks (`finalVerifySteps(config, projects)`).

## Read first

- `src/runner/resolveMerge.ts` — whole file (94 lines)
- `src/runner/runAll.ts` — `mergeBase`, `runAll` (summaries, `end`, exit codes), the
  `not-run` outcome
- `src/runner/runAll.spec.ts` — merge-conflict cases to extend
- `src/runner/runAll.spec.ts` — the existing merge-conflict cases (there is no `resolveMerge.spec.ts`)
- `src/events/eventStore.ts` — `completeEvent`, `createEventStore`
- `src/ui/dashboardStore.ts` (`ImproveView`, `phaseLabel`, `improve` handling), `src/ui/Dashboard.tsx`
  (`ImproveLine`), `src/ui/Dashboard.spec.tsx`; `src/cli/eventLines.ts` (`phase`)
- The driver from DS-3 (`MERGE_ACTIVITY`, the merge follow-ups)

## Changes

- `resolveMerge.ts`: `ResolveMergeDeps` takes `driver` (plus a buffered `log`, or builds it from
  the spec names it gets); the result union of DSD-11; the settle checks; no `session.run`.
- `runAll.ts`: pass the driver, write and commit the buffered events (DSD-10), map the result
  to the run end (DSD-11). Drop the account passing DS-4 left.
- `eventLines.ts` / `dashboardStore.ts` / `Dashboard.tsx`: the merge phase line and label, the
  side-session panel rename (DSD-16); spec assertions on `improve` in the view follow — an
  expected change.

## Done when

- `runAll.spec.ts` (temp repo with a real conflict; assert the conflict happened): resolved
  merge → merge commit without run-log files, then a `chore(specrun): run --all merge session
log` commit with merge-scope events in every present spec's log; a limit hit during the merge
  waits and resumes; a stop during the merge → exit 0, merge aborted, every spec `not-run`;
  weekly → exit 75; a failed session → today's error with the reason, exit 1.
- Dashboard store spec: a merge phase opens the side-session panel with the conflict label, an
  `MERGE_ACTIVITY` update sets its tool.
- `grep -rn "\.session\.run(" src --exclude=*.spec.ts` finds only `src/session/sessionDriver.ts`.
- `npm run check` is green.
