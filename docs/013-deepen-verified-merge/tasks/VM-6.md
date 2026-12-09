# VM-6 — runVerify no longer locks; task verify uses the lock helper

Phase 3 · Needs: VM-4, VM-5 · Implements: VMD-11

After VM-4 and VM-5 only the task verify passes a `lock` to `runVerify`. Remove the option and
let the task work module hold the lock through the helper from VM-2, so the verify-lock wiring
exists in exactly two places that use one helper.

## Decisions

- **VMD-11** — `src/verify/verifyLock.ts` `holdVerifyLock(lock: VerifyLock | undefined, wait: VerifyLockWait): Promise<Lock>` (no lock → a lock that releases nothing; an abort rejects with the `AbortError`). `runVerify` loses its `lock` option; the caller holds the lock around it. Callers: the verified merge (before the merge) and the task work module's task verify (inside its `try`, so an abort still resets the index; the verify phase after the lock is held — CTD-10 as today). `runAll.lockOption` and `closeSpec.acquireMergeVerifyLock` are gone.
- Behaviour unchanged: the task's `verify-wait` phase while waiting, the `verify` phase once held, the `<task>: <message>` warning on give-up, the index reset after an abort, and the lock released after the last step (reruns included), also on an error. Waiting is not part of `durationMs`.

## Read first

- `src/verify/verify.ts` — `RunVerifyInput.lock`, `runVerify`
- `src/verify/verify.spec.ts` — the lock cases of `runVerify`
- The task work module from 012 (`src/runner/taskWork.ts`) — the task verify and its `lock` callback (before 012: `src/runner/runSpec.ts`, search `verifyLock.acquire`)
- `src/merge/verifiedMerge.ts` — how it holds the lock and passes it
- `src/verify/verifyLock.ts` — `holdVerifyLock`

## Changes

- `verify.ts`: drop `lock` from `RunVerifyInput` and the acquire / release in `runVerify` (it runs the steps only).
- The task work module: take the lock with `holdVerifyLock` inside the existing `try`, emit the verify phase, run `runVerify`, release in `finally` before or with the index reset.
- `verifiedMerge.ts`: pass no `lock` to `runVerify`; release the held lock after the verify.
- `verify.spec.ts`: the lock cases move to the task work spec (held while the steps run, released on error) — an expected change.

## Done when

- `grep -rn "lock:" src/verify/verify.ts` finds nothing; `grep -rn "\.acquire(" src --exclude=*.spec.ts` finds only `src/verify/verifyLock.ts`.
- The task work spec's verify-lock cases (wait phase, abort resets the index, release on error) pass.
- `npm run check` is green.
