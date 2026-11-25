# MR-3 — Verify steps scoped to projects

Phase 1 · Needs: MR-2 · Implements: MRD-7

In a monorepo, a task that touches only one app runs only that app's verify steps plus the global
ones, instead of every step of every app. Steps without `projects` always run. A spec without
projects and single-map mode keep running every step.

## Decisions

- **MRD-7** — A verify step (`verify` and `verifyFinal`) gets optional `projects: [<name>]`; an
  unknown name is a config error. A step with no `projects` always runs. A step with `projects`
  runs when they intersect the given projects, and always when the given projects are all
  (`null`). Per-task verify uses the task's projects (MRD-6). The final checks use the spec's
  projects: the last task's `verifyFinal`, the close/unshelve merge check, merge-resolution and
  conflict sessions, `analyze`'s verify commands, and the fix prompt's verify commands.
  `run --all` uses the union of its specs, or all when any spec has none. The setup command is
  not scoped.
- **MRD-6** (implemented in MR-2, used here) — task projects: own `projects`, else projects of
  qualified features, else the spec's, else all (`null`). A spec's projects: its `projects`, or
  `null`.

## Read first

- `src/verify/verify.ts` — `verifySteps(config, final)` (lines 12–17): add the projects argument.
- `src/verify/verify.spec.ts` — pattern for the selection tests.
- `src/runner/runSpec.ts` — the per-task steps (around line 680, `isLastOpenTask`) and the fix
  prompt's `verifyCommands` (around line 850).
- `src/runner/runAll.ts` — `verifySteps(deps.config, true)` after merging the base into the
  shared branch (around line 163); the specs of the run are known there.
- `src/runner/resolveMerge.ts` — `checks` (line 43); `ConflictedMerge` carries no spec today.
- `src/archive/closeSpec.ts` — the merge check (around line 224); the spec is loaded there.
- `src/cli/conflictSession.ts` — `conflictResolver` `checks` (line 22).
- `src/cli/commands/analyze.ts` — `verifyCommands` (around line 136).
- `src/spec/specProjects.ts` (from MR-2) — task and spec projects.

## Changes

- `src/verify/verify.ts`: step selection takes projects (`readonly string[] | null`) and filters
  `verify` and `verifyFinal` by MRD-7, keeping order.
- Every caller passes the projects of MRD-7. runSpec per task: `verify` filtered by the task's
  projects. When the task is the last open one, `verifyFinal` is appended, filtered by the
  spec's projects. Give `verifySteps` a shape that expresses this, e.g. separate
  `{ task, final }` scopes, or a second helper for the final steps. The fix prompt's
  `verifyCommands`, closeSpec and analyze use the spec's projects for `verify` and
  `verifyFinal`. runAll uses the union over its specs (`null`
  when any is `null`). Thread a `projects` field through `ConflictedMerge` / the
  `conflictResolver` input from the callers that know the spec. Where no spec is known, pass
  `null`.
- The unshelve merge path goes through the same close merge code; make sure it passes the
  spec's projects too.

## Done when

- `verify.spec.ts`: a step without projects always runs; a step with projects runs only on
  intersection; `null` runs everything; the `verifyFinal` filtering works the same; order kept.
- A runSpec test with a two-project config: a task scoped to one project runs only its steps and
  the global ones. Copy the closest existing verify test in `src/runner/runSpec.spec.ts` and
  extend its harness.
- A closeSpec test: the merge check runs only the spec's projects' steps (extend
  `src/archive/closeSpec.spec.ts`).
- Single-map mode: all existing runner, close, runAll and analyze tests pass unchanged. Their
  calls now pass `null` or a spec without projects.
- `npm run check` green.
