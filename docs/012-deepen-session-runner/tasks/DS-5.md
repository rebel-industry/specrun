# DS-5 — The improve session runs through the driver

Phase 2 · Needs: DS-4 · Implements: DSD-9, DSD-17 (improveRun part)

`improveRun` drives its session with a copy of the loop and sums its own stats into
`improve.finished`. Move it onto the session driver (scope `improve`): the session logs
`session.*` events to the owner spec's log, waits and retries like a task, and `addSegment`
with the hand-summed stats goes.

## Decisions

- **DSD-9** — The improve drive's `log` is the owner spec's store (forwarded to the reporter).
  `improve.finished` is still appended to every spec of the run with its own findings, but no
  longer written with `stats` (the field stays nullable in the schema for legacy logs; new events
  write `stats: null`). Only the owner's `improve.finished` goes to the reporter, and its line no
  longer depends on `stats`. `addSegment`, `SessionProgress` and the hand-summed stats go;
  `ImproveRunResult.reported.costUsd` comes from the drive's totals. A weekly-low skip before any
  segment still records nothing.
- **DSD-3 (improve)** — `sessions.improve`; follow-ups `improveLimitResumePrompt`,
  `improveErrorRetryPrompt`, `improveReminderPrompt`; a stop or abort aborts the running segment
  and is checked before each segment; HEAD moved → soft reset + warn `improve session moved HEAD
<a> → <b>; soft-reset`; transcript `<…>/<owner>/improve/<id>-<segment>.jsonl.gz`; phase = the
  scope's phase.
- **DSD-12 (deps)** — `improveRun` gets the run's `driver` in its deps; `ImproveRunOptions.burn`
  is already gone (DS-4).
- Side effects:
  - Map the drive result to today's `SessionEnd`: `settled` → `reported`, `failed` → `failed`
    with `cause.reason`, `weekly` / `stopped` / `interrupted` as today. "No segment ran" is
    `totals.segments === 0`.
  - `improve.finished` keeps `sessionId`, `model`, `account` (from the drive's totals),
    `outcome`, `error`, `improvements`.
  - IMD-16 stays: the log is committed first, then leftovers are parked; the clean-tree check
    before the session stays.
  - Stats still read `improve.finished.stats` until DS-8 switches them to session events — in
    between, new improve sessions show no cost in stats. That's accepted for one task.

## Read first

- `src/runner/improveRun.ts` — `ImproveRunDeps`, `improveIn`, `finishedEvent`, `outcomeOf`,
  `runSegments`, `addSegment`, `undoCommit`, `SessionProgress`, `appendTo`
- `src/runner/improveRun.spec.ts` — the cases at ~320, 338, 365, 386, 412, 448 (limit, retry,
  reminder, HEAD, weekly) to delete, and the rest to keep
- `src/cli/eventLines.ts` — `improveFinishedLine` (its `stats === null` checks)
- `src/cli/runExecutor.ts` — `improveAfter` (deps passed to `improveRun`)
- `src/session/improvePrompt.ts` — `buildImprovePrompt`, the three follow-ups
- The driver from DS-3 and its spec

## Changes

- `improveRun.ts`: `improveIn` drives `{ scope: { kind: 'improve', owner, phase }, cwd, model,
config: () => config, prompt: () => ({ text: prompt, parts: <zeros> }), compactAt: null, entry:
<fresh entry>, log: <owner's append>, verifyCommands, settle: (improvements) => done }`.
  Delete `runSegments`, `undoCommit`, `addSegment`, `SessionProgress`, the local `errorMessage`
  / `shorten` / `isAbort` copies if nothing else needs them, and the session-related deps
  (`session`, `accounts`, `usageStore`) DS-4 left on `ImproveRunDeps`.
- `finishedEvent`: `stats: null`; non-owner `improve.finished` events are appended without
  `reporter.event`.
- `eventLines.ts` `improveFinishedLine`: print every `improve.finished` it gets (the owner's is
  the only one forwarded); `improve: no findings`, `improve failed: …`, `improve stopped` no
  longer depend on `stats`. Its spec cases follow — an expected change.
- `runExecutor.ts`: `improveAfter` passes the run's deps with the driver; no separate improve
  session there any more.
- `improveRun.spec.ts`: the harness builds a driver with the fake improve session; **delete** the
  loop cases now covered by `sessionDriver.spec.ts`; keep the improve-specific ones (skip on a
  dirty tree, weekly skip before a segment records nothing, findings per spec and the owner
  rule, parking leftovers, lock refusal, the failure line). Assertions on `stats` in
  `improve.finished` become `null` — an expected change.

## Done when

- `improveRun.spec.ts` asserts the owner's log holds improve-scope `session.started` /
  `session.finished` events and `improve.finished` with `stats: null`; other specs' logs hold
  only their `improve.finished`; the reporter got one `improve.finished`.
- `grep -n "addSegment\|runSegments\|createAccountPool\|\.session\.run(" src/runner/improveRun.ts`
  finds nothing.
- `npm run check` is green.
