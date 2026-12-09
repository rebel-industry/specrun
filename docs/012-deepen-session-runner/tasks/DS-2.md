# DS-2 — The reducer tracks the resume position

Phase 1 · Needs: DS-1 · Implements: DSD-13

Where a task's session continues is computed in two places today: the reducer knows the session
id, segment and attempts, and `runSpec.ts` rescans the log for cumulative totals, the segment of
an older session, the verify round and pending restore conflicts — and builds the session entry
three ways. Move all of it into task state and a pure `resumeEntry`, so runSpec only reads it.

## Decisions

- **DSD-13** — `TaskState` gains `sessionsById: Map<string, { nextSegment: number; cumulative:
CumulativeTotals }>` (task's segments summed per session id), `nextVerifyRound: number`
  (highest `verify.finished.round` + 1, 0 without one — RBD-22) and `pendingConflicts: string[]`
  (`task.restored.conflicts`, cleared by the task's next `session.started` — RBD-17).
  `SessionEntry = { sessionId: string | null; segment: number; previous: CumulativeTotals | null;
attempt: number; next: { reason: SessionReason; prompt: string } }`, exported from
  `src/events/taskState.ts`. Pure `resumeEntry(task: TaskState, how: 'start' | 'resume' |
'continue', next): SessionEntry`: `start` → no session, attempt `attempts + 1`; `resume`
  (interrupted) → `resumeSessionId` at `nextSegment` with its cumulative totals, attempt
  `max(1, attempts)`; `continue` (retry, re-verify fix) → `lastSessionId` at its next segment with
  its totals, attempt `max(1, attempts)`; no session id → segment 0, previous null. Improve and
  merge use a fresh entry (`sessionId: null`, segment 0, attempt 1, `next: { reason: 'start',
prompt: '' }`). `nextVerifyRound`, `cumulativeOf`, `nextSegmentOf`, `pendingConflicts` and
  `continueLatest` leave `runSpec.ts`.
- Side effects:
  - `cumulative` sums `inputTokens`, `outputTokens`, `cacheRead`, `cacheWrite`, `costUsd` of the
    task's `session.finished` events with that id — what `cumulativeOf` does today (the SDK's
    totals are cumulative, so a resumed segment needs the sum).
  - `nextSegment` per id = highest recorded `session.finished` segment + 1, as `nextSegmentOf`.
    The existing `nextSegment` (of the open session) and `latestSegments` (used after a restore)
    keep their meaning.
  - `pendingConflicts` follows `runSpec.pendingConflicts`: the latest of the task's
    `task.restored` / `session.started` decides.
  - The fresh entry constant lives next to `resumeEntry` (name it e.g. `FRESH_ENTRY`).

## Read first

- `src/events/taskState.ts` — `TaskState`, `Accumulator`, `deriveState`, `openAfterRestore`
- `src/runner/runSpec.ts` — `nextVerifyRound`, `cumulativeOf`, `nextSegmentOf`,
  `pendingConflicts`, `SessionEntry`, `NO_ROUNDS`, and their users `continueLatest`, `runTask`,
  `retryTask`, `reverifyTask`, `settleCompleted` (the verify round)
- `src/session/agentSession.ts` — `CumulativeTotals`
- `src/events/eventSchema.ts` — `SESSION_REASONS`
- `src/events/taskState.spec.ts` — fixture style for the new cases
- `src/runner/runSpec.spec.ts` — "resumes a task interrupted by an earlier run with
  crash-resume", "resumes the logged session with the conflicts after an interrupt right after a
  restore", "keeps the earlier verify log when a re-verify continues the round" (guards)

## Changes

- `taskState.ts`: the three new `TaskState` fields; `SessionEntry`, `resumeEntry` and the fresh
  entry.
- `runSpec.ts`: delete the four scanners and `continueLatest`; the entry comes from
  `resumeEntry(current, 'start' | 'resume' | 'continue', next)`. `fixRounds` and `verifyRound`
  stay with runSpec for now (runSessions' own state until DS-7), the verify round of
  `settleCompleted` comes from `nextVerifyRound`. runSpec's local `SessionEntry` type goes.
- Existing `toEqual` assertions on a whole `TaskState` gain the new fields — an expected change.

## Done when

- `taskState.spec.ts`, pure event fixtures: cumulative totals and next segment per session over
  two sessions of a task (one resumed over several segments, one anonymous); `nextVerifyRound`
  0 / after rounds 0 and 1; `pendingConflicts` set by a restore with conflicts, cleared by a
  later `session.started`, empty after a restore without conflicts; `resumeEntry` for `start`,
  `resume` (with and without a session id) and `continue`.
- Multi-run git scenarios in `runSpec.spec.ts` that only checked one of these values (segment,
  totals, round, conflicts) are replaced by the fixtures; the three guards above stay and pass.
- `grep -n "cumulativeOf\|nextSegmentOf\|pendingConflicts(\|nextVerifyRound(\|continueLatest"
src/runner/runSpec.ts` finds nothing.
- `npm run check` is green.
