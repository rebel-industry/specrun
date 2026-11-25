# MR-6 — Projects in status, stats and deviations

Phase 1 · Needs: MR-2 · Implements: MRD-5 (display part), MRD-13

In project mode a user sees which projects each spec touches, and can narrow `status`, `stats`
and `deviations` to one project, archived specs included. Single-map mode output stays exactly as
it is.

## Decisions

- **MRD-13** — In project mode only: the `specrun status` overview gets a `Projects` column
  (comma-separated, `—` when untagged); `status`, `stats` and `deviations` get
  `--project <name>`, selecting active and archived specs whose projects include the name (a
  cross-project spec matches each of its projects). An unknown name is a `spec-invalid` error
  listing the configured projects. `--project` in single-map mode is an error
  `no projects are configured`. No match gives the usual empty output, never all specs.
  `status --json` adds `projects: string[]` per spec (`[]` when untagged). `history.json` gets
  `projects: string[]` (default `[]`), recorded on archive and shelve.
- **MRD-5 (display part)** — An untagged spec shows `—`, matches no `--project` filter, and
  single-spec `status` warns
  `<specsDir>/<spec>/tasks.yaml: no projects — every project's verify steps run`. Archived specs
  without projects show `—` as well.

```
$ specrun status
Spec                  Projects          Tasks   State
010-task-manager      —                 3/7     running
011-unit-export       bro, simulator    0/5     new
```

The mockup shows only the new column. The other columns keep today's names and order, and the
Projects column goes right after the spec name.

## Read first

- `src/cli/commands/status.ts` — overview table and `--json` (lines 49–130), shelved overviews.
- `src/cli/commands/stats.ts` — options and `loadRunHistory` call (lines 109–135).
- `src/cli/commands/deviations.ts` + `src/cli/deviationListing.ts` — `selectDeviations`.
- `src/cli/specInputs.ts` — `loadRunHistory`: an empty name list means all specs.
- `src/archive/history.ts` — `HistorySchema` (add `projects`, defaulted).
- `src/archive/archiveSpec.ts` — where `history.json` is written (around line 230).
- `src/cli/commands/status.spec.ts`, `stats.spec.ts`, `deviations.spec.ts` — test patterns.
- `docs/json-output.md` — documents `stats` and `deviations` JSON.

## Changes

- `history.ts`: `projects: z.array(z.string()).default([])`; `archiveSpec.ts` records the spec's
  `projects` (shelve goes through it).
- A shared helper (e.g. in `specInputs.ts`) resolving `--project <name>` to the matching active
  and archived spec names. It validates the name per MRD-13. When nothing matches, the command
  prints its empty output and doesn't fall back to all specs.
- `status.ts`: Projects column and `projects` in JSON in project mode; MRD-5 warning in
  single-spec status; `--project`.
- `stats.ts`, `deviations.ts`: `--project`, combinable with named specs (intersection).
- `docs/json-output.md`: note that `--project` filters input. Document `projects` in status JSON
  if status JSON is documented there; otherwise add a short note under the stats section.

## Done when

- `status.spec.ts`: column with tagged, untagged and archived/shelved specs; `--project` filter;
  JSON `projects`; MRD-5 warning; single-map output unchanged (existing cases untouched).
- `stats.spec.ts` / `deviations.spec.ts`: `--project` keeps only matching specs (a cross-project
  spec counts for each project); no match gives empty output; unknown name and single-map mode
  errors.
- An archived `history.json` without `projects` still parses.
- `npm run check` green.
