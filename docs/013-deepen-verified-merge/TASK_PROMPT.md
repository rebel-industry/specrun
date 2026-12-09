Spec **Deepen the verified merge** (`docs/013-deepen-verified-merge/`), task **{TASK}**.
Decision IDs `VMD-n` refer to the decision log in `docs/013-deepen-verified-merge/README.md` —
open it only for a decision the brief cites but doesn't quote.

## Rules of this spec

- A refactor: behaviour stays as it is except the changes the decision log names. Those are: the
  run --all lock order and the abort end (VMD-12), the resolver contract and its merge commit
  message (VMD-5), the Claude Code resolver prompt and progress line (VMD-9), and the unified
  claude-missing headline (VMD-10). Error texts and codes stay. Existing tests are the safety net;
  change them only where the brief names an expected change.
- Replace, don't layer (VMD-13): no compatibility re-exports or wrappers of `mergeInto`,
  `mergeBase`, `resolveMerge` or the per-command launch code. Callers move to the new module, and
  duplicated tests are deleted, not kept beside the new ones.
- Conflict tests must make the conflict really happen and assert that it did (docs/testing.md
  "Conflict tests"). Use real git in temp dirs; never call `claude` or the Agent SDK.
- Specs 011 and 012 renamed and moved code (Spec workspace, session driver, task work). Line
  numbers in briefs predate them; find code by the symbol named.
- Read `docs/testing.md` before writing the first test. While iterating run only the tests you
  touch: `npx vitest run <path>`.
