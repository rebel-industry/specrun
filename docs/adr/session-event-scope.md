---
id: session-event-scope
title: Session events carry a scope — a task, an improve session or a merge
status: proposed
date: 2026-12-09
keywords:
  [session events, scope, run log, events.jsonl, improve session, merge session, analytics, stats]
specs: [012-deepen-session-runner]
superseded_by:
---

# Session events carry a scope — a task, an improve session or a merge

## Context

`session.started`, `session.identified` and `session.finished` require a `task`. Only task
sessions write them; improve sessions write a single `improve.finished` and sum their own stats
(`addSegment`), and merge-conflict sessions of `run --all` write nothing. That second stats path
caused the IM-7 spec bug and the IM-16 fix, and merge sessions cost money nobody sees. The session
driver (`session-driver`) runs all three kinds and should log them one way.

## Options considered

- **A scope instead of the bare task field** — `scope` is `{ kind: 'task', task }`,
  `{ kind: 'improve' }` or `{ kind: 'merge' }`; one event path for stats and analytics. Chosen.
- **Callbacks, improve keeps `improve.finished` only** — no schema change, but stats keeps two
  code paths and merges stay invisible.
- **Separate `improve.session.*` event types** — leaves existing events alone, but every reader
  needs a second branch anyway.

## Decision

Every `session.*` event carries a `scope` discriminated union of `task`, `improve` and `merge`.
Events written before this decision carry `task` and are read as `{ kind: 'task', task }`; the run
log is never rewritten. The task-state reducer folds only task scopes. An improve session logs to
its owner spec's log; a merge session of `run --all` logs to the log of every spec the run holds,
and stats count a session once by its session id.

## Consequences

- Stats and analytics read one event path; `addSegment` and the hand-summed improve totals go.
- Merge sessions' cost shows up in stats.
- Every reader of `session.*` events (reducer, stats, analytics, dashboard, event lines) must
  handle the scope and the legacy `task` form.
- A new session kind is a schema change: a new scope variant.
