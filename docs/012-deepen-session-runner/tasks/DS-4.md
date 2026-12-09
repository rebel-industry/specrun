# DS-4 — Task sessions run through the driver

Phase 2 · Needs: DS-3 · Implements: DSD-12, DSD-13 (entry use), DSD-17 (runSpec part)

`runSpec` drives task sessions with its own loop. Move it onto the session driver from DS-3:
`runExecutor` creates one driver per run and hands it down; `runSessions` and its account pool
go; the duplicated cases leave `runSpec.spec.ts`.

## Decisions

- **DSD-12** — `createRunExecutor`'s `execute` creates one driver per run (`sessions: { task:
createSdkSession(), improve: createImproveSdkSession() }`, `burn` from the flags, the run's
  accounts, usage store, reporter, stop, signal) and passes it as `driver` in the deps of
  `runSpec`, `runAll` (→ every `runSpec` and the merge) and `improveRun`. `RunSpecDeps` loses
  `session`, `accounts`, `usageStore`; `RunSpecOptions.burn`, `RunAllOptions.burn`,
  `ImproveRunOptions.burn` go; `ResolveMergeDeps` takes `driver` instead of `session` /
  `account`.
- **DSD-2 (settle)** — `Settle<T> = { kind: 'done'; value: T } | { kind: 'continue'; reason:
SessionReason; prompt: string } | { kind: 'fail'; why: string }`; `continue` resumes the same
  session (verify-fix).
- **DSD-5 (result)** — `drive` returns `settled | failed(cause) | weekly | stopped | interrupted`
  plus totals; `failed.cause = { source: 'agent' | 'max-turns' | 'protocol' | 'error'; reason;
kind? }`.
- **DSD-13 (entry)** — runSpec builds the entry with `resumeEntry(task, 'start' | 'resume' |
'continue', next)`.
- Side effects:
  - runSpec maps the drive result: `settled` → the task ended in a commit or a block (null);
    `failed` → `blockTask(task, cause.source, cause.reason, cause.kind)` (null); `weekly` →
    `paused-weekly` with today's message (single vs several accounts); `stopped` → today's
    `stoppedWhileWaiting` end; `interrupted` → `interrupted`.
  - `settle` wraps today's `settleCompleted` (still in runSpec until DS-7): `fix` →
    `continue('verify-fix', prompt)` (fix round + 1, verify round + 1), else `done`.
  - Until DS-5 / DS-6, `improveRun` and `resolveMerge` still call their sessions: give
    `ImproveRunDeps` its own `session`, `accounts`, `usageStore` fields (instead of picking them
    from `RunSpecDeps`) and keep passing them from `runExecutor`; `runAll.mergeBase` keeps
    passing an account. DS-5 / DS-6 remove that.
  - `accounts.length === 1` (for the weekly message) comes from what runExecutor knows; pass a
    flag or read it from the driver — don't keep the account list in `RunSpecDeps` for it.

## Read first

- `src/runner/runSpec.ts` — `RunSpecDeps`, `RunSpecOptions`, the pool setup, `runSessions`,
  `runTask`, `retryTask`, `reverifyTask`, `pausedWeekly`, `stoppedWhileWaiting`
- `src/cli/runExecutor.ts` — `createRunExecutor` / `execute` (`runDeps`), `improveAfter`
- `src/runner/runAll.ts` — `RunAllOptions.burn` and where it is passed on; `mergeBase`'s
  `resolveMerge` call
- `src/runner/improveRun.ts` — `ImproveRunDeps`
- `src/runner/runSpec.spec.ts` — the harness (lines 89–140) and the cases to delete
- `src/runner/runAll.spec.ts`, `src/runner/improveRun.spec.ts`, `src/cli/commands/run.spec.ts`
  — their deps builders follow the new `RunSpecDeps`
- The driver from DS-3 and its spec (what is covered there)

## Changes

- `runSpec.ts`: replace the pool and `runSessions` by `deps.driver.drive({ scope: { kind:
'task', … }, cwd: worktree, model, config: () => config, prompt: () => buildPrompt(…),
compactAt, entry, log: append, verifyCommands, settle })`; delete the moved helpers
  (`checkHead`, `errorMessage` duplicates, `shorten`, the follow-up imports runSpec no longer
  needs).
- `runExecutor.ts`: create the driver per run; `RunSpecDeps.driver`.
- `runAll.ts` / `improveRun.ts`: drop `burn` options; deps types follow.
- `runSpec.spec.ts`: the harness builds a driver with the fake session (a small helper in the
  spec, or in `test/fakes/` if the runAll / improveRun specs need it too). **Delete** the cases
  now covered by `sessionDriver.spec.ts`: "waits for the reset after a limit hit…", the
  `transient session errors` block, "ends a limit wait at once on a stop request", "waits before
  a task while the session window is low", "stops with exit 75 when the weekly window is low",
  "nudges once…", "undoes an agent commit…", the `runSpec with several accounts` block and
  `runSpec with the implicit account` (move it to the driver spec if DS-3 didn't cover it).
  Keep one smoke case that a limit wait resumes the task to a commit.

## Done when

- `grep -rn "createAccountPool\|\.session\.run(" src/runner/runSpec.ts` finds nothing.
- `runSpec.spec.ts` keeps its task-level orchestration cases (order, verify/fix, commit, block,
  phases, resume, filter, locks, exit codes) and they pass; harness changes are expected.
- `run.spec.ts` / `runAll.spec.ts` / `improveRun.spec.ts` pass with the deps changes only.
- `npm run check` is green.
