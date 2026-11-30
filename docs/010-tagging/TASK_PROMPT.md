Spec **Spec tags on close** (`docs/010-tagging/`), task **{TASK}**. Decision IDs `TGD-n` refer to
the decision log in `docs/010-tagging/README.md` — open it only for a decision the brief cites but
doesn't quote.

## Rules of this spec

- Close keeps every per-task commit: never squash, rebase or rewrite history (TGD-9).
- Tags are local: nothing in this spec pushes (TGD-7).
- The base merge of `run --all` (`src/runner/runAll.ts`) stays as it is (TGD-1).
- Git tests use a real repository in a temp dir (`docs/testing.md`, "Git in tests").
