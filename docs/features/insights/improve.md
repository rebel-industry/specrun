---
id: insights/improve
title: Improve sessions
status: draft
depends_on:
  - insights/run-log
  - insights/review
  - specs/lifecycle
  - run/orchestration
code:
  - src/improve/
  - src/cli/commands/improve.ts
  - src/cli/claudeCodeSession.ts
  - src/cli/offerImprove.ts
  - src/runner/improveRun.ts
  - src/runner/accountPool.ts
  - src/session/improveTools.ts
  - src/session/improvePrompt.ts
  - src/session/improveProtocol.md
  - plugin/skills/improve-codebase-architecture/
  - src/session/sessionDriver.ts
tests:
  - src/improve/improvements.spec.ts
  - src/improve/mergedSpecs.spec.ts
  - src/improve/improveMessage.spec.ts
  - src/cli/commands/improve.spec.ts
  - src/cli/claudeCodeSession.spec.ts
  - src/cli/offerImprove.spec.ts
  - src/runner/improveRun.spec.ts
  - src/session/improveTools.spec.ts
  - src/session/improvePrompt.spec.ts
  - src/session/sessionDriver.spec.ts
specs:
  - 008-improve
  - 010-tagging
  - 012-deepen-session-runner
  - 013-deepen-verified-merge
adrs:
  - session-driver
  - session-event-scope
keywords:
  - improve
  - improve session
  - improvement
  - improveEvery
  - improveAfterRun
  - architecture
  - specrun improve
  - improve offer
---

# Improve sessions

## Purpose

Gives finished specs a second look at the architecture: a user looks for refactorings with the
`improve-codebase-architecture` skill, interactively or unattended after a run, and the findings
reach the same review as the deviations. Design: [SRD-45](../../v1/README.md).

## Capabilities

- A user can start an interactive improve session with `specrun improve`, focused on the last merged specs, and see the message without starting it.
- After every tenth merged spec (configurable, or never) closing, unshelving or archiving offers an improve session on the latest specs.
- A user can see in the status overview how many merged specs remain until the next offer.
- A user can turn on an unattended improve session for a run with a flag, a key in the dashboard or the config; it explores the code after the last task and reports its findings.
- The unattended session knows the run's specs, their tasks and their deviations, and names the deviations each improvement explains.
- Improvements are kept in the run log and in the archive, and reach the deviation review, which settles them together with the deviations.
- A user can see what improve sessions cost in stats and in the machine-readable output.
- A user can commit what an interactive improve session changed when the checkout was clean before it.
- An unattended improve session logs its session lines, waits and retries like a task; its cost comes from those session events.

## Expectations

- Without the flag, the config key or an offer answered yes, nothing about improve happens.
- An unattended improve session never changes the branch: leftover changes are parked and named in a warning.
- Skipping or failing the unattended session never changes the run's exit code; it needs a complete run and a clean workspace.
- It waits for and switches accounts like a task session; a stop request ends it without findings, an abort ends the run with 130.
- Its cost counts once per run, whatever its outcome; improve sessions are not task samples.
- An improvement found again with the same title, files and problem keeps its id, so reviewed ones stay reviewed.
- A newer reported result replaces the findings of the earlier one; a failed or stopped one does not.

## Pitfalls

- The offer counts only merged specs with samples; shelved specs and archives without samples don't count.
- The focus given to the skill is a hint from the git range of the specs; in a shallow clone it may be missing or wide.
- Token use is one total, not split by input, output and cache.
