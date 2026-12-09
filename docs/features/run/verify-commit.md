---
id: run/verify-commit
title: Verify, fix and commit
status: draft
depends_on:
  - run/orchestration
  - run/workspace
  - setup/config
code:
  - src/verify/
  - src/verify/verifyLock.ts
  - src/merge/verifiedMerge.ts
  - src/git/git.ts
  - src/git/commitMessage.ts
  - src/config/configDiff.ts
  - src/runner/configChange.ts
  - src/runner/selfHosted.ts
  - src/runner/taskWork.ts
tests:
  - src/verify/verify.spec.ts
  - src/verify/verifyLock.spec.ts
  - src/merge/verifiedMerge.spec.ts
  - src/git/git.spec.ts
  - src/git/commitMessage.spec.ts
  - src/config/configDiff.spec.ts
  - src/runner/selfHosted.spec.ts
  - src/runner/taskWork.spec.ts
specs:
  - 005-retry-blocked
  - 006-epics
  - 007-monorepo-support
  - 009-context-and-turns
  - 012-deepen-session-runner
  - 013-deepen-verified-merge
adrs:
  - monorepo-projects
  - session-driver
keywords:
  - verify
  - commit
  - parked work
  - fix rounds
  - trailers
  - config change
  - projects
---

# Verify, fix and commit

## Purpose

Turns a finished agent session into a trustworthy commit, or keeps the failed work for a human,
so only checked work lands on the spec branch. Design: [SRD-6, SRD-22, SRD-24, SRD-41, SRD-44](../../v1/README.md).

## Capabilities

- After a task is reported complete, the user's configured check steps run in order; the first red step stops them.
- A red step runs once more before it counts as red, so a flaky check does not send the task back to the agent.
- Verifies of several specrun runs on one machine take turns; a waiting verify says whom it waits for and takes over a lock left by a dead process.
- A red check gives the same agent session the failure summary so it can fix its work, up to a configured number of rounds.
- A green check produces one commit on the spec branch, with the agent's message and summary.
- Every commit carries the task and session as trailers, plus any extra trailers the user configured.
- A task that stays red, or that the agent blocks, is blocked and its changes are parked under a git ref the user can inspect.
- Parked work is restored into the workspace when its task is retried; if it conflicts with the current branch, a plain run blocks the task again and a retry keeps the conflicts for the agent to resolve.
- Verify logs are kept per round and never overwritten: the round continues over earlier verifies of the task, and the log name carries the short git tree hash of the checked changes.
- The generated index is refreshed before each verify and task commit, so checks and commits see it current; a repo with nothing to index gets no file.
- After parking, the next task starts from a clean tree.
- A task that changes the project's specrun config is checked with the new config right away; on green the change gets its own commit, which is also applied to the branch the user has checked out, so the next run uses it too.
- If the config change can't be applied to the user's checkout safely, the run says so and leaves the user's files alone.
- When specrun runs a spec of its own repo, a config change is checked by the build on the spec branch, so a setting that spec introduces is accepted before that build is installed; such a setting reaches the user's checkout only with the merge.
- In project mode a task's check steps are limited to the projects of the task; the final steps run for the spec's projects on the last task and on merges.

## Expectations

- The index text comes from one generator; the runner never builds its own.
- Nothing is committed unless every verify step passed.
- The agent never runs git; commits, parking and cleaning are the runner's.
- Parked work includes untracked files but not ignored ones, and is never lost by a later run; it is removed only after the task is committed.
- The commit subject names the task, even if the agent's message left it out.
- The failure summary the agent gets is short enough to act on, not the full output.
- An invalid config written by the agent is handed back to it like a failed check, never adopted.
- A config change that removes a check step shows up for review as a deviation.

## Pitfalls

- Restoring parked work needs a clean tree, and during a run the run log (events and PROGRESS.md) is always modified; commit the run log first.
- A spec that fails to load counts as touching all projects when a merge check picks its steps.

## Out of scope

- Pushing or merging; that is `specs/lifecycle`.
