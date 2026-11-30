# CT-7 — One verify at a time on the machine

Phase 1 · Needs: CT-6 · Implements: CTD-10, CTD-11

Features: run/verify-commit, run/dashboard

Runs in different repos take turns verifying, so test suites don't slow each other into timeouts.
Agents keep working in parallel.

## Decisions

- **CTD-10** — `~/.specrun/locks/verify.lock` (pid, as the run locks) is held for a whole verify incl.
  reruns, by task verifies, re-verifies and merge verifies (`close`, `unshelve`, `run --all`), and released
  also on an error or abort. A verify that finds it held by a live process polls with
  `clock.sleep` every 2 s; `signal` aborts the wait. A lock of a dead or unreadable pid is taken
  over; two waiters taking over at once never both hold it. Waiting isn't part of `durationMs`.
  _default_ — after 60 minutes of waiting the verify runs without the lock and a warning is logged;
  always on, no config key; waiters are not ordered.
- **CTD-11** — the lock is injected (an optional `verifyLock` in the deps of `runSpec`, `runAll` and
  `closeSpec`); without it nothing is locked. Only the CLI passes the real one, built from
  `deps.homedir()`. No test touches the real home folder: this repo's own verify runs its tests
  while the outer specrun holds the lock.
- While it waits the dashboard shows `<task> waiting to verify (pid <n>)` and the plain log prints
  `verify <task> waits for another specrun verify (pid <n>) …` once.

## Read first

- `src/verify/verify.ts` — `runVerify`, as changed by CT-6
- `src/runner/lock.ts` + `lock.spec.ts` — `acquireLock`, its takeover (unlink, then create) and its
  reentrance for the own pid
- `src/limits/clock.ts` — `Clock`, abort; `test/fakes/fakeClock.ts`
- `src/runner/runSpec.ts` — `RunSpecDeps` (88–117), the verify in `settleCompleted` (535–583), the
  abort handling in `loop` (1070–1076)
- `src/runner/runAll.ts` — the merge verify (170–176); `src/archive/closeSpec.ts` — deps and verify
  (289–300)
- `src/runner/reporter.ts` — `RunPhase` (31–47); `src/ui/dashboardStore.ts` — `phaseLabel` (87–112);
  `src/cli/eventLines.ts` — phases (115–140)
- `src/cli/runExecutor.ts` (around 274) and the callers of `closeSpec` / its merge part in
  `src/cli/commands/` — where the deps are built; `src/limits/usageStore.ts` — a file under
  `~/.specrun`

## Changes

- New `src/verify/verifyLock.ts` + spec: the waiting lock (path, pid, `isAlive`, clock, signal,
  `onWait`, `onWarning`). Leave the behaviour of `acquireLock` for run locks as it is.
- `RunVerifyInput`: an optional lock; `runVerify` takes it before the first step and releases it in
  `finally`.
- `runSpec`, `runAll`, `closeSpec` and the merge part `unshelve` shares with it, plus their CLI
  wiring. In `runSpec` the wait sits inside the `try` whose `finally` resets the index.
- A new `RunPhase` kind for the wait and its two texts; `close` prints the plain line without a task.
- `README.md`: one sentence next to the verify paragraph.

## Done when

- `verifyLock.spec.ts`, in a temp folder with a fake clock: free → taken; held by a live pid → waits,
  reports once and gets it after release; dead and unreadable pid → taken over; a takeover race has
  one holder; abort rejects with `AbortError`; after 60 minutes it continues without the lock, warns,
  and its release leaves the other holder's file alone.
- `verify.spec.ts`: released after green, red and a throwing runner; no lock → as before.
- `runSpec.spec.ts`: an abort while waiting ends the run as `interrupted`, the index is reset, and
  the next run verifies the task without a new agent session.
- Reporter specs: both texts.
- Expected changes: exhaustive lists of `RunPhase` kinds.
