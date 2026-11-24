# RB-8 — Update the feature map and docs

Phase 1 · Needs: all · Implements: RBD-14 (docs part)

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standard: the **feature-map** skill.

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec (`005-retry-blocked`) to `specs:` of every touched feature doc.
  Obey the detail rule of the feature-map skill. Only a human sets `verified`; keep the status
  you found. No new feature docs: everything extends existing ones.
- **RBD-14** (docs part) — the feature docs say: a blocked task is recovered by `specrun run`
  (verify) or `specrun run --retry-blocked` (others), and `set … todo --discard-work` starts
  over.
- No glossary exists in this repo, and no term changes were agreed.

## Read first

- `docs/features/README.md` — index and diagram (check, likely unchanged)
- `docs/features/run/orchestration.md` — "A user can retry blocked tasks …" and the capability
  on sessions without a result
- `docs/features/run/verify-commit.md` — parking capabilities and "Parked work … is never lost"
- `docs/features/specs/format.md` — status and set
- `docs/features/run/dashboard.md`, `docs/features/setup/config.md` — block source on the
  row, `transientRetries`
- `docs/v1/README.md` — SRD-22 row (line ~104)
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- `orchestration.md`:
  - plain run re-verifies verify-blocked tasks and re-runs verify after an interrupt following
    completion;
  - `--retry-blocked` continues the session on the restored work;
  - transient errors are retried before a block.
- `verify-commit.md`: parked work is restored on retry, and conflicts are handled as in the
  spec; add `src/git/git.ts` restore tests if a test path changed.
- `specs/format.md`: status shows the block source, parked and next action; `set` refuses to
  drop parked work without `--discard-work`.
- `dashboard.md` / `setup/config.md`: as needed.
- `docs/v1/README.md` SRD-22: append `(2026-11-24) Restored on retry: 005-retry-blocked RBD-3–RBD-9.`
  Change nothing else in the row.

## Done when

- `specrun features check` is green.
- Every touched feature lists `005-retry-blocked` under `specs:`.
- `npm run check` is green.
