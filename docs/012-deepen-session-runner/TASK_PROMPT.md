Spec **Deepen the session runner** (`docs/012-deepen-session-runner/`), task **{TASK}**.
Decision IDs `DSD-n` refer to the decision log in `docs/012-deepen-session-runner/README.md` —
open it only for a decision the brief cites but doesn't quote. The ADRs `docs/adr/session-driver.md`
and `docs/adr/session-event-scope.md` state the intent.

## Rules of this spec

- A refactor: behaviour stays as it is except the changes the decision log names (improve and
  merge sessions log `session.*` events, merge waits/retries and ends, the merge stats line).
  Existing tests are the safety net; change them only where the brief names an expected change.
- Replace, don't layer (DSD-17): no compatibility re-exports or wrappers of the old loops and
  helpers — callers move to the new module, duplicated tests are deleted, not kept beside the new
  ones.
- Event logs are append-only: never rewrite `events.jsonl`; legacy events are upgraded when read
  (DSD-7).
- Line numbers in briefs predate spec 011; find code by the symbol named.
- Read `docs/testing.md` before writing the first test. While iterating run only the tests you
  touch: `npx vitest run <path>`.
