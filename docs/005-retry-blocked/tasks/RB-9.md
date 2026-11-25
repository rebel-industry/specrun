# RB-9 — Resume the task's session after a restore and record session ids early

Phase 1 · Needs: RB-4 · Implements: RBD-17, RBD-18

Going back to unfinished work should continue the session that did the work whenever its id is
known. Two gaps break that today, and this task closes both.

## Decisions

- **RBD-17** — a task interrupted after a `task.restored` with no session after it resumes the
  task's `lastSessionId`: same attempt, next segment of that session. It doesn't start fresh.
  When that restore kept conflicts (`task.restored.conflicts` not empty), the resume prompt names
  the conflicting files and says to resolve them first. A fresh session starts only when the task
  never had a session id.
  - Today: `deriveState` leaves `resumeSessionId` null after a lone restore (RB-1 chose that,
    and the review overturned it). `nextAction` returns `resume`, and `runTask`'s default path
    then starts a **fresh** session with the plain `crashResumePrompt()`, because it reads only
    `resumeSessionId`.
- **RBD-18** — the runner appends a new event
  `session.identified { task, sessionId, segment }` as soon as a **new** session's id is known,
  i.e. on the SDK's first message carrying `session_id`. Resumed segments already know their
  id, so they append nothing. The reducer treats it like a `session.started` with that id: it
  feeds `lastSessionId`, and the open session's `sessionId` so a crash resumes it.
  - Today a new session's `session.started` has `sessionId: null`, and the id first lands in
    `session.finished`. A hard crash mid-session (kill, power loss) loses it.
- Logs from before this spec, and logs without `session.identified`, derive the same states as
  today. The session count (`totals.sessions`) must not double-count a session that has both
  `session.identified` and `session.finished`.

## Read first

- `src/events/taskState.ts` — `Accumulator`, the `task.restored` case (~line 171), the
  open-session handling at the end of `deriveState` (~205–216), `lastSessionId` (~124)
- `src/events/eventSchema.ts` — `SessionStartedSchema` (~126), the `EventSchema` union
- `src/session/agentSession.ts` — `SegmentInput` (~34)
- `src/session/sdkSession.ts` — `record()` (~186), where the first `session_id` is caught
- `src/runner/runSpec.ts` — `runSessions` (~683), `continueLatest` (~896), `runTask` (~1036)
- `src/session/followUps.ts` — `crashResumePrompt`, `blockRetryPrompt`
- `src/ui/dashboardStore.ts` and `src/analytics/` — consumers that switch on event types; check
  that a new event type is ignored or handled
- `src/events/taskState.spec.ts`, `src/runner/runSpec.spec.ts` — the RB-1 / RB-4 cases on
  restore and crash-resume as patterns; the fake session in `docs/testing.md`

## Changes

- `eventSchema.ts`: `SessionIdentifiedSchema` (`t: 'session.identified'`) in the union.
- `agentSession.ts` / `sdkSession.ts`: an optional `onSessionId(sessionId)` in `SegmentInput`,
  called once when a new session's id is first seen. The fake session in tests supports it.
- `runSpec.ts`: pass `onSessionId` that appends `session.identified`. On the resume path of an
  interrupted task with no `resumeSessionId` whose latest event is a `task.restored`, use
  `continueLatest`. Alternatively, let the reducer fill `resumeSessionId` / `nextSegment` from
  `lastSessionId` on a lone restore. Pick one place and say which in your notes. Add the
  restore's conflicts to the resume prompt (e.g. a `conflicts` parameter on `crashResumePrompt`).
- `taskState.ts`: the reducer rules above.
- Feature docs: `run/orchestration` (resume continues the task's session even after a hard crash
  or an interrupt right after a restore), `insights/run-log` (the new event).

## Done when

- `taskState.spec.ts`: a lone `task.restored` after a block with an earlier session →
  `interrupted` with `resumeSessionId` = that session, or the runner case covers it if you chose
  the runner. `session.identified` without `session.finished` → `interrupted` resuming that id.
  The session count isn't doubled.
- `runSpec.spec.ts`:
  - interrupted after a restore with conflicts → a session resuming the logged id, with the
    conflicting file in the prompt and the same attempt;
  - a new session appends `session.identified` with the fake's id before `session.finished`.
- `eventStore.spec.ts` round-trips `session.identified`.
- All existing cases pass unchanged except where this brief names a change. `npm run check` is
  green.
