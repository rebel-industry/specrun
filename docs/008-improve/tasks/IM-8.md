# IM-8 — Extract the account pool from runSpec

Phase 2 · Needs: — · Implements: IMD-17 · Features: `run/limits`, `run/accounts`

Pure refactor: choosing, probing, waiting for and switching accounts moves from closures in `runSpec` into a module, so the improve step can use the same logic. No behaviour changes.

## Decisions

- **IMD-17** (Limits and errors) — Before each segment the same account choice, probe, wait and switch as for a task; a limit hit mid-session waits and resumes the session. Every account weekly-low → skipped. Transient errors retry up to `transientRetries`. Any other end (error, max-turns, no call twice) logs `improve failed: <why>`. Skipping or failing never changes the run's exit code. A stop request (`s`, first Ctrl+C) ends improve without findings and the questions follow; an abort (second Ctrl+C, SIGTERM) ends with 130.

## Read first

- `src/runner/runSpec.ts` lines 345–495 (pool state, `wait`, `usageOf`, `choose`, `refreshUsage`, `waitFor`, `pauseCheck`), 600–632 (`switchTo`), 880–925 and 940–957 (snapshot after a segment, limit hit, error wait)
- `src/limits/policy.ts`, `src/limits/usageStore.ts`, `src/limits/clock.ts` — what the pool calls
- `src/runner/stopRequest.ts`, `src/runner/reporter.ts`
- `src/runner/runSpec.spec.ts` — the safety net; `test/fakes/fakeClock.ts` for the new spec
- `src/events/eventSchema.ts` — `limit.wait` (task optional), `account.switched` (task required), `usage.snapshot`

## Changes

- `src/runner/accountPool.ts`: `createAccountPool(deps)` with `deps` = accounts, burn, clock, usageStore, reporter, stop, signal and `append`. Operations: pause check before a segment (account, stop or stopped), record a snapshot seen in a segment, record a limit hit and decide what follows, switch to an account, wait (also for an error retry).
- The `task` argument may be `null`: `limit.wait` then has no task and no `account.switched` is appended.
- `runSpec.ts` uses the pool; `RunAccount` and `SNAPSHOT_MAX_AGE_MS` stay importable from `runSpec.ts`.
- Order of events and of reporter calls stays exactly as it is.

## Done when

- `runSpec.spec.ts` and `runAll.spec.ts` pass **without any change**.
- `src/runner/accountPool.spec.ts`: go, wait then go, all weekly-low → stop, a stop request ends a wait, an abort rejects, a limit hit blocks the account and switches with `burn`, `null` task appends no switch.
- No pool state (`snapshots`, `blockedUntil`, `unlogged`, `probeFailing`, `lastAccount`) is left in `runSpec.ts`.
