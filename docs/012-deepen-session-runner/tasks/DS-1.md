# DS-1 — Session events carry a scope

Phase 1 · Needs: — · Implements: DSD-7, DSD-8

`session.*` and `analytics.session` events name a `task` today, so only task sessions can log
them. Replace the field with a `scope` (task, improve or merge), upgrade legacy lines when read,
and make every reader handle the scope. Only task sessions write these events after this task;
improve and merge sessions start writing them in DS-5 / DS-6.

## Decisions

- **DSD-7** — `SessionScopeSchema = z.discriminatedUnion('kind', [{ kind: 'task', task }, { kind:
'improve' }, { kind: 'merge' }])`, type `SessionScope`, in `src/events/eventSchema.ts`.
  `session.started`, `session.identified`, `session.finished` and `analytics.session` carry
  `scope` instead of `task`. `parseEvents` (`src/events/eventStore.ts`) upgrades a legacy line of
  these types (`task`, no `scope`) to `scope: { kind: 'task', task }` before validation;
  `events.jsonl` is never rewritten. `deriveState` folds only task scopes (a session event's task
  is `scope.task`); `state.sessions` stays task-only.
- **DSD-8** — `eventLines`: `session.started` → task `▶ <task> <title> (<reason>, <model>)[ on
<account>]` (today), improve `▶ improve (<reason>, <model>)[ on <account>]`, merge
  `▶ merge (…)`; `session.finished` → `■ <task> session ended (…)` / `■ improve session ended
(…)` / `■ merge session ended (…)`; per-task tallies only for task scope. Dashboard: `models` /
  `running` only for task scope, `activeAccount` from any `session.started`. `latestMetrics` and
  `analyze` read task-scope analytics only. `accountSummary` and `verifySummary.sessionMs` count
  task-scope `session.finished` only.
- Side effects: `parseEvents` is the one parser, also for logs read from git (archive, history),
  so the upgrade covers them. Stats JSON keeps `version: 1`.

## Read first

- `src/events/eventSchema.ts` — `SessionStartedSchema`, `SessionIdentifiedSchema`,
  `SessionFinishedSchema`, `AnalyticsSessionSchema`, `NewEvent`
- `src/events/eventStore.ts` — `parseEvents` (where the upgrade goes), `completeEvent`
- `src/events/taskState.ts` — `deriveState` (the `'task' in event` filter at the top of the loop,
  `isSessionEvent`, `SessionStats`)
- `src/runner/runSpec.ts` — the three `session.*` appends in `runSessions`
- `src/analytics/recordAnalytics.ts` (`RecordAnalyticsInput.task`) and
  `src/analytics/latestMetrics.ts` (`metricsKey`)
- `src/cli/eventLines.ts` — `session.started` / `session.finished` cases, `tallies`
- `src/ui/dashboardStore.ts` — `record`, the `session.started` case of `event`
- `src/stats/aggregate.ts` — `verifySummary` (`sessionMs`), `accountSummary`
- `src/cli/commands/analyze.ts` — the reindex loop calling `recordAnalytics`
- `src/events/eventStore.spec.ts`, `src/events/taskState.spec.ts` — patterns for the new cases

## Changes

- `eventSchema.ts`: add `SessionScopeSchema` / `SessionScope`; the four schemas take `scope`
  instead of `task`.
- `eventStore.ts` `parseEvents`: upgrade legacy lines of the four types before `safeParse`.
- `taskState.ts`: session events count for `scope.task` when `scope.kind === 'task'`; other
  scopes are ignored. `SessionStats` keeps a `task` field (taken from the scope) so its readers
  don't change.
- `runSpec.ts`: write `scope: { kind: 'task', task: task.id }` on the three session events.
  `recordAnalytics` takes a `scope` instead of `task` and writes it.
- Readers per DSD-8: `eventLines.ts`, `dashboardStore.ts`, `latestMetrics.ts`, `analyze.ts`,
  `aggregate.ts`.
- Test fixtures and helpers that build these events (grep `t: 'session.` and
  `t: 'analytics.session'` in `src/**/*.spec.ts`, `src/**/*.spec.tsx` and `test/`) switch to
  `scope` — an expected change.

## Done when

- `eventStore.spec.ts`: a legacy `session.finished` line with `task` reads as task scope; a line
  with `scope: { kind: 'improve' }` reads unchanged; the file is not rewritten.
- `taskState.spec.ts`: improve- and merge-scope session events change neither task state nor
  `state.sessions`; legacy and new task-scope events fold the same.
- `eventLines.spec.ts`: the improve and merge start / end lines of DSD-8; tallies ignore them.
- Dashboard store spec: an improve-scope `session.started` sets the active account but no
  running task or model.
- `aggregate.spec.ts`: `accountSummary` and `verifySummary.sessionMs` skip non-task scopes.
- All other existing tests pass, unchanged except the fixture switch to `scope`.
- `npm run check` is green.
