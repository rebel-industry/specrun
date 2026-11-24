# RB-4 — Runner: re-verify, retry from parked work, conflicts

Phase 1 · Needs: RB-1, RB-2, RB-3 · Implements: RBD-3, RBD-4, RBD-5, RBD-6, RBD-7, RBD-8, RBD-9

The runner stops throwing parked work away. A plain run re-verifies verify-blocked and
interrupted-after-complete tasks with no agent. `--retry-blocked` restores the work and
continues the original session. A task commit deletes its parked ref.

## Decisions

- **RBD-3** — a plain `specrun run` restores the parked work of tasks blocked by `verify` and
  runs only the verify stage, with no agent. Green → commit with the recorded `completed`
  payload and session id. Tasks blocked for any other reason wait for `--retry-blocked`.
- **RBD-4** — in a plain run, a red re-verify blocks again at once (source `verify`, work parked
  again) without a session. Reason:
  `verify step "<name>" still failing on re-verify; log: <file>`. Log warning:
  `fix the environment and run again, or --retry-blocked to let the agent fix it (verify runs in <worktree> on <branch>)`.
- **RBD-5** — `--retry-blocked` restores the parked work and continues the original session
  (`lastSessionId`) with session reason `block-retry` and a prompt naming the source and reason:
  work restored, re-read the brief because it may have changed, end with `complete_task` /
  `block_task`. The attempt stays the same (no `+1`). Without a session id, a fresh session
  starts with the built prompt plus the same retry text appended. For source `verify` it
  re-verifies first. Red → fix rounds (`verifyFixRounds`, a fresh budget) in the resumed session
  with the verify-failed prompt.
- **RBD-6** — restoring applies the parked commit's change onto the current HEAD with a 3-way
  merge, unstaged.
  - In a plain run a conflict aborts the restore (tree clean again) and appends a new
    `task.blocked` with the previous `source` and `kind`, the same `parkedRef` and reason
    `parked work conflicts with HEAD (<files>)`. Log warning:
    `resolve by hand, --retry-blocked, or set todo --discard-work`.
  - With `--retry-blocked` the conflict markers stay in the tree, and the session gets the files
    and the instruction to resolve the conflicts first. This also applies to source `verify`,
    which then skips the re-verify.
- **RBD-7** — `task.restored { task, parkedRef, mode: 'verify' | 'session', conflicts }`,
  appended once the parked work is in the worktree (not on an aborted restore). No parked ref
  → no restore and no event.
- **RBD-8** — a task interrupted after `complete_task` and before its commit or block
  (`resumeAt` verify) re-runs the verify stage on the work in the tree, with no agent and no
  restore, and with the normal fix-round budget.
- **RBD-9** — after a task commit, the runner deletes `refs/specrun/parked/<spec>/<task>` if it
  exists.
- A task is attempted at most once per run (the existing `attempted` set), so a red re-verify
  can't loop.

## Read first

- `src/runner/runSpec.ts` — `runTask` and the verify-and-settle function RB-3 extracted (its
  notes name it); `blockTask` (~464), `commitTask` (~415), `loop` and `notRunnable` (end of the
  file), `previewDone`
- `src/session/followUps.ts` — `crashResumePrompt` / `verifyFailedPrompt` as the pattern for
  the new prompt
- `src/session/buildPrompt.ts` — `buildPrompt`, for the fresh-session case with the retry text
  appended
- `src/runner/runSpec.spec.ts` — harness (`setupRepo`, `createFakeSession`) and the cases
  "blocks and parks a task that stays red …" (line ~328) and "resumes a task interrupted by an
  earlier run with crash-resume" (line ~500) as patterns
- `src/runner/runAll.ts` — passes `retryBlocked` through (line ~269). Check that its counts and
  "nothing to do" detection still hold.

## Changes

- `runTask` dispatches on the next-action function from RB-1:
  - `start` / `resume`: as today;
  - `re-verify`: restore if blocked (mode `verify`), then the verify-and-settle stage with fix
    rounds 0 (plain run) or `verifyFixRounds` (`--retry-blocked`, or RBD-8). Its `fix` result
    continues the loop by resuming `lastSessionId`;
  - `retry`: restore (mode `session`, `keep` on conflict), then a `block-retry` session.
- Logs as in the walkthrough: `↻ <id> restoring parked work (<source>) → verify`,
  `✓ <id> verify green → committed <sha7>`,
  `✗ <id> verify still red (<step>); parked again` + the RBD-4 hint,
  `↻ <id> interrupted after complete_task → verify`.
- `followUps.ts`: `blockRetryPrompt(block, conflicts)` with the texts of RBD-5 / RBD-6.
- `commitTask` deletes the parked ref (RBD-9).
- `notRunnable` shows `(use --retry-blocked)` only for the `wait-retry` action. The "nothing
  runnable" message keeps its wording.

## Done when

- `runSpec.spec.ts` gets cases for:
  - verify-blocked plain run: green → committed with the logged payload's subject, no
    `session.started`, `task.restored` mode `verify`, ref deleted;
  - same, still red → blocked again with the RBD-4 reason, no session, ref holds the work;
  - agent-blocked plain run → untouched;
  - `--retry-blocked` on an agent block → `task.restored` mode `session`, a `block-retry`
    session resuming the logged session id with the same attempt, then commit;
  - `--retry-blocked` on a verify block that stays red → a `verify-fix` session;
  - restore conflict in a plain run → new `task.blocked` with the conflict reason and same
    source, tree clean;
  - restore conflict with `--retry-blocked` → session prompt names the file;
  - interrupted after `complete_task` → verify without a session, then commit.
- The case "resumes a task interrupted by an earlier run with crash-resume" still passes (an
  interrupt during the session, not after `complete_task`). The other existing cases pass
  unchanged.
- `npm run check` is green.
