---
id: run/orchestration
title: Run orchestration
status: draft
depends_on:
  - run/workspace
  - run/verify-commit
  - run/limits
  - run/dashboard
  - run/accounts
  - specs/format
  - insights/run-log
code:
  - src/runner/
  - src/session/
  - src/cli/commands/run.ts
  - src/cli/runExecutor.ts
  - src/runner/improveRun.ts
  - src/runner/accountPool.ts
  - src/session/compaction.ts
  - src/session/sessionDriver.ts
  - src/runner/taskWork.ts
  - src/merge/sdkResolver.ts
  - src/merge/verifiedMerge.ts
  - src/merge/resolver.ts
tests:
  - src/runner/runSpec.spec.ts
  - src/runner/runAll.spec.ts
  - src/runner/lock.spec.ts
  - src/session/buildPrompt.spec.ts
  - src/session/specrunTools.spec.ts
  - src/session/followUps.spec.ts
  - src/session/compaction.spec.ts
  - src/runner/improveRun.spec.ts
  - src/runner/accountPool.spec.ts
  - src/cli/commands/run.spec.ts
  - src/session/sessionDriver.spec.ts
  - src/runner/taskWork.spec.ts
  - src/merge/sdkResolver.spec.ts
  - src/merge/verifiedMerge.spec.ts
specs:
  - 004-multi-account
  - 005-retry-blocked
  - 006-epics
  - 007-monorepo-support
  - 008-improve
  - 009-context-and-turns
  - 011-deepen-spec-workspace
  - 012-deepen-session-runner
  - 013-deepen-verified-merge
adrs:
  - monorepo-projects
  - session-driver
  - session-event-scope
keywords:
  - run
  - orchestration
  - session
  - resume
  - all-specs
  - exit code
  - lock
  - improve
---

# Run orchestration

## Purpose

Works through a spec's tasks unattended, one agent session per task, so a user can start a run
and come back to committed work. Design: [SRD-3, SRD-4, SRD-8, SRD-9](../../v1/README.md).

## Capabilities

- A user can run a spec and every task whose dependencies are done is worked on, the lowest open phase first.
- A user can run a single task of a spec instead of the whole list.
- Each task gets its own agent session, which sees the runner protocol, the spec's task rules, the task brief and the notes that its finished dependencies left.
- An agent ends its task by reporting it complete (summary, commit message, notes, deviations) or blocked (reason); the runner takes it from there.
- A user can run again after any interruption and the run continues where it stopped; an interrupted session is resumed with its context, even after a hard crash mid-session or an interrupt right after parked work was restored (then any conflicting files are named first). A fresh session starts only when the task never had a session id.
- A user can retry blocked tasks; tasks that need a blocked one wait instead of failing.
- A plain run re-verifies a task that was blocked by a red check, on its restored work, and does the same for a task interrupted after it was reported complete.
- A run with the retry option restores the parked work of any other blocked task and continues its session on it.
- A transient error ends a session, such as an overloaded service or a dropped connection. The run waits and continues the session up to the configured count in a row before it blocks the task.
- A long session of a task whose size sets a compaction size is compacted by the agent SDK; the task prompt is given again after each compaction, so the agent keeps its brief.
- A user can run without naming a spec and see which specs could be started (with the retry option where only blocked tasks are left), without starting anything.
- A user can run every spec of the repository in one go, one after another in a shared workspace, and gets a summary row per spec.
- When the base conflicts with the shared branch on a later all-specs run, an agent session resolves and stages the conflicts; specrun then checks for markers, commits the merge (subject `Merge <ref> into <target>`, body naming the resolved files, commit trailers) and runs the check before the specs run. A session that cannot resolve them, or leaves conflict markers, undoes the merge and aborts the run. A conflict only in the generated index is regenerated and needs no session.
- A user can preview that all-specs run (order, state, reasons it would refuse) without changing anything.
- A user can run with several Claude accounts; each session uses the account the run chose, see [run/accounts](accounts.md).
- A task that ends a session without a result gets a follow-up prompt asking for one before it is blocked.
- In project mode the task prompt lists the projects, so an agent knows where each lives.
- A run with the improve option explores the code of its specs unattended after the last task; see [insights/improve](../insights/improve.md).
- The merge session of an all-specs run waits out usage limits and retries transient errors like a task session; a stop request or weekly limit during it ends the run like during a spec.

## Expectations

- Only one run works on a spec at a time; a live lock refuses a second run.
- The agent only edits files; the runner owns git and `tasks.yaml` is never written by it.
- Task status is derived from the run log, never stored separately.
- A later phase may run while an earlier one waits for a blocked task; phases only order work.
- The all-specs run refuses to start while a spec has its own worktree or branch, including a custom branch that already exists.
- A failing, stopped or interrupted spec ends the all-specs run with that spec's exit code.
- Without a global configuration the run uses one implicit account and behaves as before.
- A blocked task is recovered by a plain run (red check) or by a run with the retry option (all other causes); starting over without the parked work is a deliberate status override.
- An abort (Ctrl-C) while the all-specs run waits for the verify lock before its base merge leaves the shared worktree untouched and exits 130.
- Exit codes are stable: 0 done or stopped on request, 1 failure, 75 weekly limit, 130 interrupted.
- The improve step runs only after a complete run with exit code 0, once, and never changes the run's exit code, except an abort (130).

## Pitfalls

- A session that reaches the turn limit blocks the task; the limit applies per session, not per task.
- Blocked tasks don't keep their phase open; the run ends only when no task can be re-verified or retried either.

## Out of scope

- Running tasks of one spec in parallel.
