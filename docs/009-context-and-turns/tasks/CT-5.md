# CT-5 — Update the feature map

Phase 3 · Needs: all · Implements: —

Bring the feature docs in line with what this spec built, so the next planning session finds current
docs. Standard: the **feature-map** skill.

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec to `specs:` of every touched feature doc. Obey the detail rule of the
  feature-map skill. Only a human sets `verified`; keep the status you found.
- No new feature, ADR or term.

## Read first

- `docs/features/README.md` — index and diagram
- `docs/features/insights/run-log.md`, `docs/features/insights/stats.md`,
  `docs/features/run/orchestration.md`, `docs/features/setup/config.md`,
  `docs/features/specs/authoring.md`, `docs/features/run/verify-commit.md`,
  `docs/features/run/dashboard.md` — the touched docs
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- `insights/run-log`, `insights/stats`: turns are counted per segment; counts recorded before this
  spec are too low for resumed tasks (`## Pitfalls`).
- `run/orchestration`: long sessions of XL tasks are compacted and keep their task prompt; code and
  test paths of the new module.
- `run/verify-commit`: a red step runs once more before it counts; verifies on one machine take
  turns; code and test paths of the lock module. `insights/run-log`, `insights/stats`: reruns are
  recorded and counted. `run/dashboard`: the wait is shown.
- `setup/config`: the compaction size per task size.
- `specs/authoring`: only `specs:`, unless the doc describes the changed rules.
- Regenerate the index with `npx tsx src/cli/main.ts index` if keywords or summaries changed.

## Done when

- `npx tsx src/cli/main.ts check` is green.
- Every touched feature lists this spec under `specs:`.
