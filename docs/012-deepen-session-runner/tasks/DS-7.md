# DS-7 — The task work module

Phase 3 · Needs: DS-4 · Implements: DSD-14, DSD-17 (task work part)

About 350 lines of closures in `runSpec()` settle a task's closing call — config adoption, staged
verify, fix rounds, commit, parking, restoring parked work — sharing the mutable `settled` /
`config`. They are only testable by driving a whole run. Move them into a task work module with
its own spec, so runSpec's `settle` is three lines.

## Decisions

- **DSD-14** — `src/runner/taskWork.ts` + `taskWork.spec.ts`: `createTaskWork(deps)` owns the
  settling of a closing call — `settle(task, completion, mode) → committed(commit) | fix(prompt)
| blocked(step)`: config adoption (SRD-41/44), `task.completed` appended (with a config
  deviation) before verify — only in `session` mode, staged verify with its log (SRD-42, IXD-11,
  CTD-10, MRD-7), fix-round budget (counted per task since `begin(task)`; `session` mode:
  `config.verifyFixRounds`; `re-verify` (plain run): none, red reason `on re-verify`; `verify`
  (interrupted after complete_task, or a verify block with --retry-blocked): a fresh budget, the
  next fix counts as round 1), commit (budget check, PROGRESS.md preview, indexes,
  `task.committed` with stat, parked-ref deletion — RBD-9), config commit and propagation,
  `block(task, cause)` (config back to the committed one, log committed first, then parking —
  SRD-22), restoring parked work and blocking on a conflict (RBD-6/7), `commitRunLog`. It holds
  the committed and the in-force config (`config()`). runSpec keeps dispatch, the loop and run
  events; its `settle` maps `fix` to `continue('verify-fix', prompt)` and anything else to
  `done`. `onPayload` and the 6-field input go.
- **DSD-13 (rounds)** — the verify round comes from `TaskState.nextVerifyRound` (RBD-22: rounds
  continue over every earlier verify of the task, so no log is overwritten).
- MRD-1 / `monorepo-projects` (accepted): verify steps keep coming from `verifySteps(config, {
task: taskProjects(…), final: isLastOpenTask(…) ? specProjects(spec) : 'skip' })` and
  `finalVerifySteps`.
- Side effects: event order stays — `task.completed` before `verify.finished`, `verify.finished`
  before `config.committed` / `task.committed`, `task.blocked` before the run-log commit and the
  parking. The verify log stays outside the worktree (`.specrun/logs/<spec>/`). The driver's
  `config` getter reads `taskWork.config()`.

## Read first

- `src/runner/runSpec.ts` — `settled` / `config`, `commitRunLog`, `budgetCheck`, `parkedRefOf`,
  `commitTask`, `commitConfig`, `blockTask`, `settleCompleted`, `previewDone`, `restoreWork`,
  `blockOnConflict`, `reverifyTask`, `retryTask`, the drive's `settle`
- `src/runner/configChange.ts` — `readWorktreeConfig`, `propagateConfig`, `configDeviation`,
  `invalidConfigResult`, `unknownKeysPropagation`
- `src/runner/selfHosted.ts` — `worktreeBuildValidator` (default validator)
- `src/verify/verify.ts` — `runVerify`, `verifySteps`; `src/verify/verifyLock.ts`
- `src/runner/runSpec.spec.ts` — the blocks `runSpec with a config change (SRD-41)`,
  `… config edit of a newer specrun build (SRD-44)`, `… with parked work (RBD-3 … RBD-9)` (from
  ~1110 to the end) and the verify cases at ~349–502, to move or keep
- `src/runner/selfHosted.spec.ts` and the config-change block of `runSpec.spec.ts` — temp-repo setup to copy

## Changes

- New `src/runner/taskWork.ts` with the closures above as one module; deps: worktree, repoRoot,
  the loaded spec, initial config, `git`, `run`, `append`, `currentState`, reporter, signal,
  `verifyLock?`, `validateWorktreeConfig`, `onConfigChange?`, log paths and log dir, whether
  worktrees are on. Names beyond `createTaskWork` / `settle` / `block` / `config` are yours.
- `runSpec.ts`: creates the task work after the worktree; `runTask` / `retryTask` /
  `reverifyTask` call `begin`, `settle`, `restore…`, `block`; a `failed` drive result goes to
  `block`. The closures, `SettleResult`, `RedReason`, `Restore`, `NO_ROUNDS` and the fix-round
  counting in runSpec go.
- `configChange.ts` / `selfHosted.ts`: only if a signature has to follow.
- New `src/runner/taskWork.spec.ts` (temp git repo + verify config, no session fake, no
  accounts): the moved config-change, SRD-44 and parked-work cases, rewritten against
  `taskWork`; staged verify (SRD-42), index before verify (IXD-11), fix → `fix` prompt, red
  after the last round → blocked and parked, CTD-8 rerun, budget check.

## Done when

- `runSpec.spec.ts` keeps one orchestration case each for: verify red → fix in the same
  session → commit; a verify-blocked task re-verified in a plain run; `--retry-blocked` restoring
  parked work into a session; a config change committed before the task. The other moved cases
  live in `taskWork.spec.ts` and are deleted from `runSpec.spec.ts`.
- `grep -n "onPayload\|let settled\|settleCompleted" src/runner/runSpec.ts` finds nothing.
- `npm run check` is green.
