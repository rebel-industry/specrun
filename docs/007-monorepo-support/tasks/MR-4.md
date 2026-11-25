# MR-4 — Feature map per project and qualified ids

Phase 1 · Needs: MR-2 · Implements: MRD-2, MRD-3, MRD-5 (check warning), MRD-14

In project mode each project has its own feature map. `specrun check` validates every map, the
qualified ids that link tasks and features across projects, and groups its output by project.
Single-map mode keeps today's behaviour and output. (Indexes and ADR tags are MR-5.)

## Decisions

- **MRD-2** — In project mode the root `featuresDir` is not read. When `<featuresDir>/README.md`
  exists, `specrun check` warns
  `root feature map is ignored because projects are configured — move it into a project`.
- **MRD-3** — A qualified id is `<project>:<area>/<name>` (separator `:`). In project mode, task
  `features` must be qualified (an unqualified one is a check error
  `task <ID>: feature "<id>" must be qualified as <project>:<area>/<name>`). A feature doc's
  `depends_on` accepts local ids (same map) and qualified ids (any project's map); each is
  checked against its map (`depends_on: unknown feature "engine:combat/resolve"`). An unknown
  project prefix is an error naming it. In single-map mode a qualified id is an error.
  Cross-project dependencies are not drawn in diagrams; edges stay within a map.
- **MRD-5 (check part)** — `specrun check` warns
  `<specsDir>/<spec>/tasks.yaml: no projects — every project's verify steps run` for an active
  spec without `projects` in project mode.
- **MRD-14** — In project mode `specrun check` (and `features check`) group their output: one
  group per project, then `ADRs`, then the root index. The layout follows the mockup below. The
  exit code and the closing `<n> errors, <n> warnings` line stay. Single-map mode output is
  unchanged.

```
$ specrun check
bro       features ok · index ok
simulator features: 1 error
  tools/simulator/specrun/features/export/api.md
    depends_on: unknown feature "engine:combat/resolve"
engine    no feature map (skipped)
ADRs      ok
root index ok
1 error, 0 warnings
```

The `index ok` and `root index` parts depend on MR-5. Until then, show the single index check as
today under the root group. Shape the result so MR-5 can attach per-project index problems.

## Read first

- `src/features/loadFeatureMap.ts` — `loadFeatureMap(repoRoot, config)` reads
  `config.featuresDir` (line 60); make it take the folder (or a scope) instead.
- `src/features/checkFeatureMap.ts` — `CheckFeatureMapInput`, `depends_on` (around line 79) and
  task feature checks (around line 125).
- `src/features/featureSchema.ts` — `depends_on` uses `FeatureIdSchema`; it must also accept
  qualified ids.
- `src/features/featureRef.ts` (from MR-2) — the reference parser.
- `src/check/repoCheck.ts` — `runRepoCheck`, `RepoCheckResult`, `gatherTaskFeatures`.
- `src/cli/commands/check.ts` + `src/cli/commands/features.ts` — output.
- `src/check/repoCheck.spec.ts`, `src/cli/commands/check.spec.ts` — test patterns.
- `src/config/projects.ts` (from MR-1) — resolved projects.

## Changes

- Feature map loading and checking run per map: one map in single-map mode (root
  `featuresDir`), one per resolved project in project mode (a project without a folder is "no
  feature map (skipped)"). Problem paths stay repo-relative.
- Cross-map validation: a project's `depends_on` and the tasks' qualified `features` resolve
  against the right map's ids. The check needs all maps' ids at once. Keep `checkFeatureMap` pure
  and pass the other maps' ids in its input.
- `RepoCheckResult` gains groups (label, problems, counts). The single-map result keeps its
  current shape or an equivalent one that renders today's output byte for byte.
- `check.ts` renders groups per MRD-14 in project mode. The "nothing to check" message in project
  mode: `No feature maps or ADRs (no project has a feature folder and <adrDir>/ does not exist)`.
- MRD-2 and MRD-5 warnings.

## Done when

- `repoCheck.spec.ts` (project mode, two projects): a valid cross-project `depends_on` passes;
  an unknown one and an unknown project prefix fail. An unqualified task feature fails with the
  MRD-3 message. A qualified id in single-map mode fails. A project without a folder is skipped.
  The root map warning and the untagged spec warning appear.
- `check.spec.ts`: project-mode output matches the mockup layout; single-map output is unchanged
  (existing cases untouched).
- `features.spec.ts` and the existing feature map tests pass unchanged.
- `npm run check` green.
