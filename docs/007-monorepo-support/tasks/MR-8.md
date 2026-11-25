# MR-8 — Plugin skills for project mode

Phase 1 · Needs: MR-3, MR-5, MR-6, MR-7 · Implements: MRD-15 (skills part)

The plugin skills teach agents project mode: one feature map and index per project, qualified ids
for cross-project touch points, spec and task `projects`, ADR tags. Each skill gets a short
project-mode subsection. The single-map instructions stay as they are, because most repos keep
using them.

## Decisions

- **MRD-15 (skills part)** — Plugin skills describe project mode: **feature-map** (layout per
  project, qualified ids, cross-project `depends_on` as the place for API touch points, bootstrap
  one project at a time, `CLAUDE.md` import), **adr** (`projects` tag), **write-spec**
  (spec/task `projects`, qualified `features`), **plan** (read only touched projects' maps).
- **MRD-1** — `projects` entries `{ name, root, summary?, featuresDir?, indexFile? }`;
  `featuresDir` defaults to `<root>/specrun/features`, `indexFile` to `<root>/specrun/INDEX.md`.
- **MRD-3** — Qualified id `<project>:<area>/<name>`; required in task `features` in project
  mode; `depends_on` accepts local and qualified ids; cross-project edges are not drawn.
- **MRD-4 / MRD-6** — `tasks.yaml` top-level and per-task `projects`. A task's projects: own,
  else its qualified features' projects, else the spec's, else all.
- **MRD-7** — Verify steps with `projects` run only for tasks touching those projects.
- **MRD-8 / MRD-10** — Per-project index imported by `<root>/CLAUDE.md` as
  `@specrun/INDEX.md`. The root index lists projects and global ADRs.
- **MRD-9** — ADR `projects` tag; untagged = global.
- **MRD-12** — The plan context lists projects with their maps.

## Read first

- `plugin/skills/feature-map/SKILL.md` — sections "Layout and ids", "Updating a doc", "Index",
  "No map yet".
- `plugin/skills/feature-map/bootstrap.md` — where to say "one project at a time".
- `plugin/skills/adr/SKILL.md` + `plugin/skills/adr/templates/adr.md` — frontmatter list.
- `plugin/skills/write-spec/SKILL.md` — §3 "Living docs", §5 `tasks.yaml` paragraph.
- `plugin/skills/write-spec/templates/tasks.yaml` — the `features` comment.
- `plugin/skills/plan/SKILL.md` — §1 Context.
- The notes of MR-3 to MR-7 in this prompt — use the names and texts the code ended up with.

## Changes

- feature-map: a "Projects (monorepo)" subsection under "Layout and ids" (per-project
  `featuresDir`, qualified ids, cross-project `depends_on` for API touch points, the project's
  `CLAUDE.md` importing its index). In "Updating a doc", find docs by grepping the project's
  map. bootstrap.md: bootstrap one project's map per session.
- adr: `projects` in the frontmatter list and template (optional, omit for global ADRs).
- write-spec: in §5, the spec-level `projects` and the task `projects` (only when a task is
  narrower than its features imply), plus qualified `features` in project mode. In the
  living-docs task, update the maps of the touched projects. Template comment updated.
- plan: §1 reads the projects from the context and only the maps and indexes of the projects
  the request touches.
- Keep each skill's existing wording for single-map repos; add, don't rewrite.

## Done when

- Each of the four skills mentions project mode as listed, with ids and keys matching the code.
- `grep -n "projects" plugin/skills/*/SKILL.md` finds the new sections.
- `npm run check` green.
