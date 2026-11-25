---
id: monorepo-projects
title: A monorepo declares projects with their own feature maps and indexes; specs stay central and name their projects
status: proposed
date: 2026-11-25
keywords: [monorepo, projects, qualified id, feature map, index, specsDir, tasks.yaml]
specs: [007-monorepo-support]
superseded_by:
---

# A monorepo declares projects with their own feature maps and indexes; specs stay central and name their projects

## Context

specrun assumed one feature map, one index and one ADR folder per repo. In a monorepo with several
apps, one map grows with every app: the index and the diagram get long and every session carries
all of it. Specs often touch several apps (for example an API and its client), so they need one
shared place and one number series.

## Options considered

- **One map with areas per project** — index and diagram grow with every app, and every session
  carries all of it. Not chosen.
- **Spec folders per project** — numbering is global across folders, cross-project specs have no
  home, and specs move when they grow. Not chosen.
- **Projects with their own maps and indexes, specs central** — chosen.

## Decision

- **Projects (MRD-1)** — `projects` in `specrun.config.json` is a list of
  `{ name, root, summary?, featuresDir?, indexFile? }`. Defaults are `<root>/specrun/features` and
  `<root>/specrun/INDEX.md`. Without `projects` specrun is in single-map mode and behaves as
  before. Paths come only from the resolver in `src/config/projects.ts`.
- **Qualified ids (MRD-3)** — task features and cross-project `depends_on` (API touch points) use
  `<project>:<area>/<name>`. The maps stay separate; ids inside a map stay `<area>/<name>`.
- **Specs (MRD-4)** — there is one `specsDir` and one number series. `tasks.yaml` names `projects`,
  at spec and task level.
- **Indexes (MRD-8)** — each project has one index, imported by the project's `CLAUDE.md`. The
  root index lists the projects and the global ADRs.

## Consequences

- A session loads only the maps and indexes of the projects it touches.
- Cross-project specs have one home and one numbering.
- Authors must qualify feature ids of tasks in project mode; `specrun check` reports the rest.
- Verify steps, status, stats and the index become project-aware.
- Single-map repos are unaffected.
