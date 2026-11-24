# RB-1 — Block source, parked work and next action in the task state

Phase 1 · Needs: — · Implements: RBD-1, RBD-2, RBD-7

The derived task state learns why a task is blocked, whether work is parked, what was last
completed and what the next run will do with the task. This task changes only the event schema
and the pure reducer. The runner (RB-4), the CLI (RB-6) and the views (RB-7) build on it.

## Decisions

- **RBD-1** — `TaskState` replaces `blockedReason` with a `block` field (null unless
  `blocked`), and adds the fields below:
  `block: { reason: string; source: BlockSource | 'manual'; kind: string | null } | null`,
  `parkedRef: string | null`, `completed: { payload; sessionId } | null` (latest
  `task.completed`), `lastSessionId: string | null` (latest non-null session id of the task) and
  `resumeAt: 'session' | 'verify'` (meaningful when `interrupted`). Reducer: `task.blocked` →
  `block` from the event, `parkedRef = event.parkedRef ?? null`. `manual.status blocked` →
  `block.source = 'manual'`, `parkedRef` unchanged. `manual.status todo | done` and
  `task.committed` → `parkedRef` and `completed` null. `task.completed` → `completed`. The latest
  of `session.started` / `task.completed` / `task.restored` after the latest status event decides
  `resumeAt`: `task.completed` or a `task.restored` with mode `verify` → `verify`, otherwise
  `session`. A `task.restored` alone (no session after it) also leaves the task `interrupted`.
- **RBD-2** — a pure `nextAction(state, { retryBlocked })` in `taskState.ts` returns `start`
  (todo), `resume` (interrupted, `resumeAt` session), `re-verify` (interrupted with `resumeAt`
  verify, or blocked with source `verify` and `parkedRef` and `completed` set), `retry` (any
  other blocked task with `retryBlocked`), `wait-retry` (blocked, without the flag) or null
  (done). `runnableTasks` lets in every task whose action is `start`, `resume`, `re-verify` or
  `retry` and whose needs are done. The runner and `status` both use it.
- **RBD-7** — the new event
  `task.restored { task, parkedRef, mode: 'verify' | 'session', conflicts: string[] }`, appended once the parked work is in the worktree (not on an aborted restore). No parked
  ref → no restore and no event. Session reasons gain `block-retry` and `error-retry`.
- Also add `error-retry` to the `limit.wait` reason enum (used by RB-5).
- Logs from before this spec must derive the same statuses as today.

## Read first

- `src/events/eventSchema.ts` — `TaskBlockedSchema`, `SESSION_REASONS`, `LimitWaitSchema`,
  `ManualStatusSchema`, the `EventSchema` union (add `TaskRestoredSchema`)
- `src/events/taskState.ts` — whole file: `TaskState`, `Accumulator`, `deriveState`,
  `setStatus`, `runnableTasks`
- `src/events/taskState.spec.ts` — the patterns to extend, and the `blockedReason` assertion at
  line 134
- `src/progress/renderProgress.ts` — line 30 reads `blockedReason`
- `src/runner/runSpec.ts` — `previewDone` (lines 201–215) builds a `TaskState`, and the
  `RunReporter.waiting` reason type comes from `src/runner/reporter.ts` (`WaitingUpdate`)
- `src/ui/dashboardStore.ts` — `eventSchema` consumers that switch on event types (line ~175)

## Changes

- `eventSchema.ts`: `TaskRestoredSchema` (`t: 'task.restored'`) in the union. Extend
  `SESSION_REASONS` with `block-retry` and `error-retry`, and `LimitWaitSchema.reason` with
  `error-retry`. Export `BLOCK_SOURCES` / `BlockSource` from the `task.blocked` source enum.
- `taskState.ts`: the new fields and reducer rules above. Export `type NextAction` and
  `nextAction(task: TaskState, options: RunnableOptions): NextAction | null`. `runnableTasks`
  uses it. `lowestOpenPhase` stays as it is (blocked counts as not open).
- `reporter.ts`: `WaitingUpdate.reason` gains `error-retry` (take the type from the event
  schema so the two can't drift).
- Mechanical follow-ups so the build stays green: `renderProgress.ts` reads `block?.reason`
  (no other output change, which is RB-7), and `previewDone` in `runSpec.ts` fills the new fields.

## Done when

- `taskState.spec.ts` has cases for:
  - `block` per source and for a manual block (`source: 'manual'`, `parkedRef` kept);
  - `parkedRef` set by `task.blocked` and cleared by `task.committed`, `manual.status todo`
    and `manual.status done`;
  - `completed` and `lastSessionId`;
  - `resumeAt` `verify` after `session.finished` + `task.completed` with no status event after;
  - `resumeAt` `verify` after a lone `task.restored` mode `verify` (status `interrupted`);
  - `resumeAt` `session` after a `verify-fix` `session.started`;
  - every `nextAction` result;
  - `runnableTasks` letting in a verify-blocked task without `retryBlocked` but not an
    agent-blocked one.
- The `blockedReason` assertion at line 134 becomes a `block` assertion (expected change). All
  other existing cases pass unchanged.
- `eventStore.spec.ts` round-trips a `task.restored` event.
- `npm run check` is green.
