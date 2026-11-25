# MR-9 — Update the feature map and write the ADR

Phase 1 · Needs: all · Implements: MRD-15 (docs part), MRD-16 (ADR part)

Bring the living docs in line with what this spec built, so the next planning session finds
current docs, and record the cross-spec decision as a proposed ADR. Standards: the
**feature-map** and **adr** skills.

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add `007-monorepo-support` to `specs:` of every touched feature doc. A new feature
  gets a doc (status `draft`), an index row in the map README and a node in the diagram. Obey the
  detail rule of the feature-map skill. Only a human sets `verified`; keep the status you found.
  Project mode is a mode of existing features (config, feature map, index, ADRs, verify, status,
  stats, authoring), not a new feature, unless the detail rule says otherwise.
- **MRD-16 (ADR part)** — Write `docs/adr/monorepo-projects.md` (the folder doesn't exist yet;
  `adrDir` is `docs/adr`) as `status: proposed`, `specs: [007-monorepo-support]`, from the adr
  template. Title: "A monorepo declares projects with their own feature maps and indexes; specs
  stay central and name their projects". Decision content:
  - **MRD-1** — projects `{ name, root, summary?, featuresDir?, indexFile? }`, defaults
    `<root>/specrun/features` and `<root>/specrun/INDEX.md`; no `projects` = single-map mode.
  - **MRD-3** — qualified ids `<project>:<area>/<name>` for task features and cross-project
    `depends_on` (API touch points); maps stay separate.
  - **MRD-4** — one `specsDir` and number series; `tasks.yaml` names `projects` (spec and task).
  - **MRD-8** — one index per project imported by the project's `CLAUDE.md`; the root index lists
    projects and global ADRs.

  Options considered: one map with areas per project (index and diagram grow with every app,
  every session carries all of it); spec folders per project (global numbering across folders,
  cross-project specs have no home, specs move when they grow). Add the ADR id to `adrs:` of the
  touched feature docs, then run `specrun index`.

- `docs/features/setup/config.md` Capabilities: add projects and step `projects`. Pitfalls: the
  root feature map is ignored in project mode.

## Read first

- `docs/features/README.md` — index and diagram
- `docs/features/setup/config.md`, `docs/features/knowledge/feature-map.md`,
  `docs/features/knowledge/index.md`, `docs/features/knowledge/adrs.md`,
  `docs/features/run/verify-commit.md`, `docs/features/specs/format.md`,
  `docs/features/insights/stats.md`, `docs/features/specs/lifecycle.md`,
  `docs/features/run/orchestration.md`, `docs/features/specs/authoring.md` — touched docs
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps
- `plugin/skills/adr/SKILL.md` + `plugin/skills/adr/templates/adr.md` — ADR format

## Changes

- Update the touched feature docs: capabilities, expectations, `code` / `tests` for new files
  (`src/config/projects.ts`, `src/spec/specProjects.ts`, `src/features/featureRef.ts` and their
  tests, or the names the tasks reported), `## Pitfalls` from deviations, `keywords` (e.g.
  `projects`, `monorepo`, `qualified id`).
- Write the ADR; run `specrun index` so `docs/INDEX.md` lists it.

## Done when

- `specrun check` is green.
- Every touched feature lists `007-monorepo-support` under `specs:` and `monorepo-projects` under
  `adrs:` where the decision shapes it.
- `docs/adr/monorepo-projects.md` exists with `status: proposed` and is in `docs/INDEX.md`.
