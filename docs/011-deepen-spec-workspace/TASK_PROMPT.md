Spec **Deepen the Spec workspace module** (`docs/011-deepen-spec-workspace/`), task **{TASK}**.
Decision IDs `SWD-n` refer to the decision log in `docs/011-deepen-spec-workspace/README.md` —
open it only for a decision the brief cites but doesn't quote.

## Rules of this spec

- A refactor: behaviour stays as it is except the two fixes SWD-7 and SWD-8. Existing tests are
  the safety net; change them only where the brief names an expected change.
- Replace, don't layer (SWD-9): no compatibility re-exports or wrappers of the old helpers
  (`src/git/workspace.ts`, `activeSpecFiles`, `runsShared`) — callers move to the module.
- Refusal messages and hints keep their exact text (SWD-5).
- Read `docs/testing.md` before writing the first test. While iterating run only the tests you
  touch: `npx vitest run <path>`.
