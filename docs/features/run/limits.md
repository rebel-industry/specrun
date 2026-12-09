---
id: run/limits
title: Usage limits
status: draft
depends_on:
  - setup/config
code:
  - src/limits/
  - src/session/probeUsage.ts
  - src/accounts/
  - src/limits/usageStore.ts
  - src/session/sessionDriver.ts
tests:
  - src/limits/policy.spec.ts
  - src/limits/usage.spec.ts
  - src/limits/clock.spec.ts
  - src/limits/keepAwake.spec.ts
  - src/session/probeUsage.spec.ts
  - src/limits/usageStore.spec.ts
  - src/session/sessionDriver.spec.ts
specs:
  - 004-multi-account
  - 008-improve
  - 012-deepen-session-runner
adrs:
  - session-driver
keywords:
  - usage limits
  - plan window
  - pause
  - weekly limit
  - wait
  - keep awake
  - improve
---

# Usage limits

## Purpose

Lets a long unattended run live within a Claude plan's usage windows: it waits out the short one
and stops cleanly on the weekly one. Design: [SRD-10, SRD-25, SRD-43](../../v1/README.md).

## Capabilities

- Before each task the run checks how much of the 5-hour window is left and waits for its reset if too little remains.
- The user can set the percentage left (5-hour and weekly) below which a run waits or stops.
- A run that finds the weekly window nearly used up stops with a distinct exit code instead of waiting days.
- A session that hits a usage limit mid-task waits for the reset and then resumes the same session.
- The user can see the waiting countdown and the current usage windows while a run waits.
- With several accounts the thresholds apply per account; see [run/accounts](accounts.md) for how the run picks one.
- On macOS the machine is kept awake while a run is active.
- Usage readings and limit hits of every command are kept on the machine, so a later run or session knows an account is out until its reset without probing it again.
- Improve and merge sessions wait out limits, switch accounts and retry transient errors like task sessions.

## Expectations

- A wait ends only after the reset time plus a safety margin.
- A stop request during a wait ends the run at once.
- Waiting never loses a session; the task resumes with its context.
- Usage readings that cannot be obtained never fail the task.
- A stored reading decides alone for at most 10 minutes; only a weekly-low reading stays valid until the weekly reset.
- A broken usage store file is ignored with a warning and never stops work.
- Accounts whose token cannot read the plan usage directly are measured with a one-word request at start, so the run has limit data before the first task.
- An improve session after a run uses the same account choice, waiting and switching as a task; with every account below the weekly minimum it is skipped.

## Pitfalls

- With several accounts the run waits only when no account can work; the weekly stop needs every account below its minimum.
- Waiting for the 5-hour window can take hours; the run looks idle but is not stuck.
