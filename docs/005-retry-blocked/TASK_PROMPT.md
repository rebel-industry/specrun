Spec **Retry blocked tasks from their parked work** (`docs/005-retry-blocked/`), task **{TASK}**.
Decision IDs `RBD-n` refer to the decision log in `docs/005-retry-blocked/README.md`. Open it
only for a decision the brief cites but doesn't quote.

## Rules of this spec

- Logs written before this spec must keep loading and deriving the same statuses. The existing
  cases of `src/events/taskState.spec.ts` and `src/runner/runSpec.spec.ts` are the regression
  net, so change one only where the brief names it as an expected change.
- Parked work is never deleted from git except by the ref cleanup after a task commit (RBD-9).
  No other code path removes or overwrites a parked ref, except parking the same task again.
- Read `docs/testing.md` before writing the first test. While iterating, run only the tests
  you touch: `npx vitest run <path>`.
