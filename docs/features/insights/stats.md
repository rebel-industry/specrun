---
id: insights/stats
title: Stats, deviations and feedback
status: draft
depends_on:
  - insights/run-log
code:
  - src/stats/
  - src/cli/commands/stats.ts
  - src/cli/commands/deviations.ts
  - plugin/skills/feedback/
tests:
  - src/stats/aggregate.spec.ts
  - src/cli/commands/stats.spec.ts
  - src/archive/history.spec.ts
  - src/cli/commands/deviations.spec.ts
  - src/archive/archiveSpec.spec.ts
specs:
  - 004-multi-account
  - 007-monorepo-support
  - 008-improve
  - 009-context-and-turns
  - 012-deepen-session-runner
adrs:
  - monorepo-projects
  - session-event-scope
keywords:
  - stats
  - cost
  - deviations
  - feedback
  - history
  - calibration
  - projects
  - improve
---

# Stats, deviations and feedback

## Purpose

Shows what finished runs cost and where agents departed from their briefs, and turns that into
evidence-backed proposals to improve specs, rules and sizes. Output format: [json-output](../../json-output.md).

## Capabilities

- A user can see turns, cost and context use of finished tasks, grouped by task, model, size or spec.
- A user can get suggested size ranges calibrated from the measured tasks.
- A user can list the deviations agents reported, optionally filtered by kind (spec bug, ambiguity, constraint, test trap, scope).
- A user can see the token use of planning sessions next to run costs.
- A user can see how long verify rounds and each verify step took per spec, and what share of the task time verify took, to judge changes to the verify setup.
- A user can see how many verify steps went green only on their rerun, to spot flaky checks.
- A user can ask for feedback after runs and get proposals for briefs, task rules, skills, CLAUDE.md and sizes, each with its evidence.
- With several accounts a user can see segments, turns and cost per account.
- A user can read stats and deviations as machine-readable output, also during a run.
- In project mode stats and deviations can be filtered with `--project`, and archived specs keep their projects.
- A user can see sessions, turns, input, output and cache tokens, context and cost of improve sessions per spec, next to the task numbers and also for archived specs.
- A user can see merge sessions of all-specs runs on their own line and in the machine-readable output.

## Expectations

- Samples include only tasks that reached done.
- Verify timings count every round, also of tasks that did not reach done; specs archived before timings were kept get them from their run log in git.
- Feedback never changes anything without the user's OK, and never edits the run log or the task list.
- With very few tasks the numbers are reported but few proposals are made.
- Improve sessions are no task samples: groups, calibration and the account table stay as they are.

## Pitfalls

- Turns are counted per session segment; counts recorded before context compaction and rerun support are too low for resumed tasks and are not corrected.

## Out of scope

- Reviewing and settling single deviations and improvements — see [insights/review](review.md).
- Running improve sessions — see [insights/improve](improve.md).
