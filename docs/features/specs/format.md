---
id: specs/format
title: Spec format and status
status: draft
depends_on:
  - insights/run-log
code:
  - src/spec/
  - src/cli/commands/status.ts
  - src/cli/commands/set.ts
  - src/spec/specProjects.ts
  - src/features/featureRef.ts
tests:
  - src/spec/loadSpec.spec.ts
  - src/spec/taskOrder.spec.ts
  - src/cli/commands/status.spec.ts
  - src/cli/commands/set.spec.ts
  - src/spec/specProjects.spec.ts
specs:
  - 005-retry-blocked
  - 007-monorepo-support
  - 008-improve
  - 011-deepen-spec-workspace
  - 012-deepen-session-runner
adrs:
  - monorepo-projects
  - session-event-scope
keywords:
  - tasks.yaml
  - spec format
  - task brief
  - status
  - phases
  - needs
  - projects
  - monorepo
---

# Spec format and status

## Purpose

Defines what a spec is on disk (a task list plus one brief per task) and lets a user see and
correct where it stands. Design: [SRD-5, SRD-20](../../v1/README.md).

## Capabilities

- A user can describe a spec as a task list with ids, titles, phases, dependencies, model and size, plus one brief per task.
- A task can depend on named tasks or on all others; dependencies on later phases are rejected.
- A spec can add its own rules to every task's prompt.
- A user can validate a spec and gets every problem named (ids, needs, cycles, missing briefs).
- A user can see all specs at a glance, or one spec's task table, branch, worktree and lock.
- A spec of an all-specs run shows the shared branch `specrun/all`.
- A user can get the same status as JSON for scripts.
- A user can override a task's status by hand, with a required reason that is recorded.
- A user can see why a task is blocked, whether parked work exists and what the next run will do with it.
- A manual override that would drop parked work is refused unless the user explicitly chooses to discard it, which starts the task over.
- A spec and its tasks can name the `projects` they touch; a task's projects must be inside the spec's, and task features may be qualified with a project.
- Status shows the projects of each spec in project mode, and warns about a spec that names none.
- A user can see in the status what is left before a finished spec can be closed, and the next command.
- A user can see in the status overview how many merged specs remain until the next improve offer.

## Expectations

- The task list is authored by humans and never written by specrun.
- A task's status comes from the run log; a manual override is an event in it, not an edit.
- Task ids are unique and match the required pattern; dependency cycles are an error.
- Briefs are self-contained; a missing brief fails validation.

## Pitfalls

- Unqualified or unknown-prefix features don't narrow a task's projects.

## Out of scope

- Writing the spec; that is `specs/authoring`.
