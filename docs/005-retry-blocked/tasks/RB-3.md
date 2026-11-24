# RB-3 — Extract the verify-and-settle stage of runTask (refactor)

Phase 1 · Needs: — · Implements: preparation for RBD-3, RBD-5, RBD-8

`runTask` in `src/runner/runSpec.ts` mixes the session loop with the stage after
`complete_task`: config change check, staged verify, commit, fix round or block. RB-4 must start
that stage without a session (re-verify a restored or interrupted task). This task moves it
into its own function inside `runSpec`, with **no behaviour change**. The existing runner tests
are the safety net.

## Decisions

- Behaviour, event order and event contents stay exactly the same (SRD-41 config change before
  verify, SRD-42 staged verify, SRD-6 / SRD-24 commit).
- The extracted stage must be callable with only what the log provides: the task, the
  `complete_task` payload, the session id (may be null), the verify round number and the fix
  rounds left. It returns what the caller does next: committed, a fix round with the
  verify-failed prompt, or blocked.
- It does not append `task.completed` itself. The session path appends it before the stage as
  today, and RB-4's re-verify path doesn't append one (the payload is already logged).

## Read first

- `src/runner/runSpec.ts` — `runTask` (lines 530–801), especially lines 709–801 from the
  `complete_task` check to the final `blockTask`; `blockTask` (464–486), `commitTask` (from 415),
  `readWorktreeConfig` / `commitConfig` usage, `fixRounds` / `verifyRound`
- `src/runner/runSpec.spec.ts` — the verify cases at lines 264–356 (verifyFinal, fix round,
  staged verify, blocked and parked); they must pass unchanged
- `src/session/followUps.ts` — `verifyFailedPrompt`, used by the fix-round result

## Changes

- In `runSpec.ts`, add an inner function (closure over the run's state like `blockTask`), e.g.
  `settleCompleted(task, { payload, sessionId, verifyRound, fixRoundsLeft })`, holding the lines
  from the config read through the commit / fix / block decision.
- Its result is a discriminated union: `{ kind: 'committed' }`, `{ kind: 'blocked' }` or
  `{ kind: 'fix'; prompt: string }`.
- `runTask` calls it after appending `task.completed` and maps the result onto its loop (`fix`
  → `next = { reason: 'verify-fix', prompt }; continue`).
- Keep `config` / `settled` handling identical: the config change is in force during verify and
  reset on block.

## Done when

- `npx vitest run src/runner` passes with no test changed.
- `runTask` no longer contains the verify / commit code, and the new function has a doc comment
  saying it runs without a session, too.
- `npm run check` is green.
