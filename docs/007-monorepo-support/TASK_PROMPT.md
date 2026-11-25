Spec **Monorepo support** (`docs/007-monorepo-support/`), task **{TASK}**. Decision IDs `MRD-n`
refer to the decision log in `docs/007-monorepo-support/README.md` — open it only for a decision
the brief cites but doesn't quote.

## Rules of this spec

- **Single-map mode is the regression net.** A config without `projects` behaves exactly as
  before. Existing tests stay green unchanged, except for assertions the brief names as expected
  changes.
- Project paths (`featuresDir`, `indexFile` of a project) come only from the resolver MR-1
  created. Never derive `<root>/specrun/...` anywhere else (MRD-1).
- New checks on repo content are warnings unless a decision says error. `specrun check` is a
  verify step in every repo using specrun, so a new error fails every task there.
- Read `docs/testing.md` before writing the first test.
