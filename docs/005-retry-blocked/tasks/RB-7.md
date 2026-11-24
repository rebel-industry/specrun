# RB-7 — PROGRESS.md and dashboard show the block source

Phase 1 · Needs: RB-1 · Implements: RBD-12

The generated `PROGRESS.md` and the run dashboard show why a task is blocked and whether its
work is parked.

## Decisions

- **RBD-12** — the PROGRESS.md status cell reads `blocked (<source>) · parked` (with `· parked`
  only when a ref is parked; the over-budget suffix stays), and the summary cell keeps the block
  reason. The dashboard row of a blocked task reads `blocked (<source>)`.
- PROGRESS.md must stay Prettier-formatted and deterministic (`format:check` runs on it).

## Read first

- `src/progress/renderProgress.ts` — `statusLabel`, and the summary cell at line 30
- `src/progress/renderProgress.spec.ts` — the patterns and any snapshot or exact-table assertions
- `src/ui/dashboardStore.ts` — `TaskRowView` and the row build at line ~142 (status from the
  derived state)
- `src/ui/TaskRow.tsx` — `stats()`, the `blocked` case
- `src/ui/dashboardStore.spec.ts` — "marks committed and blocked tasks …" (line ~186)
- `src/ui/Dashboard.spec.tsx` — frame assertions on a blocked row, if any

## Changes

- `renderProgress.ts`: `statusLabel` builds `<status>[ (<source>)][ · parked][ (over budget)]`.
  The source comes from the block fields of RB-1, `manual` included. The summary cell takes the
  block reason.
- `dashboardStore.ts`: `TaskRowView` gains `blockSource: string | null`, filled from the derived
  state.
- `TaskRow.tsx`: the `blocked` case renders `blocked (<source>)` (just `blocked` when the source
  is null).

## Done when

- `renderProgress.spec.ts` asserts the label for a verify-blocked parked task, an agent-blocked
  task without a parked ref, and an over-budget blocked task. Existing exact-table assertions
  that contain a blocked row are updated (expected change). Others pass unchanged.
- `dashboardStore.spec.ts` / `Dashboard.spec.tsx`: a blocked row shows `blocked (agent)`. The
  case at line ~186 is updated for the new field (expected change).
- `npm run check` is green, including `format:check` on a regenerated PROGRESS.md.
