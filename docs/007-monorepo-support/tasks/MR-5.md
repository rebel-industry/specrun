# MR-5 — ADR projects and per-project indexes

Phase 1 · Needs: MR-4 · Implements: MRD-8, MRD-9, MRD-10

In project mode every project gets its own generated index (its features plus the ADRs tagged
with it), which its `CLAUDE.md` imports. The root index becomes an overview of projects and
global ADRs. The runner, `specrun index`, the check and merge-conflict handling all handle every
index. Single-map mode is unchanged.

## Decisions

- **MRD-8** — In project mode `specrun index`, the runner and merge-conflict handling write one
  index per project at its `indexFile`. It lists that project's features (same line format as
  today) and the ADRs whose `projects` include it. A project with no map and no tagged ADRs gets
  no file. The root `indexFile` is written in project mode with `## Projects`
  (one line per project, `- <name> <root> — <summary> · index: <indexFile>` with the name in backticks, no index part when the
  project has none; summary part omitted when empty) and `## Decisions` (ADRs without `projects`,
  line format as today). The root header comment names the ADR folder; a project header names its
  feature folder and the ADR folder. `specrun check` reports each index as missing (warning) or
  stale (error) as today. A merge conflict in any generated index (root or project) is resolved by
  regenerating; only the generated indexes are staged. One renderer still builds all index text
  (IXD-10).
- **MRD-9** — One `adrDir` and global ids stay. ADR frontmatter gets optional
  `projects: [<name>]` (default `[]` = global). The check reports an unknown name as an error. In
  single-map mode a non-empty `projects` is an error `projects: no projects are configured`.
- **MRD-10** — For each project whose index is written, `specrun check` warns when
  `<root>/CLAUDE.md` is missing or doesn't contain the import `@<indexFile relative to root>`:
  `warning: <root>/CLAUDE.md does not import the project index — add "@specrun/INDEX.md"` (the
  actual relative path).

## Read first

- `src/index/renderIndex.ts` — `renderIndex`, the only text builder; extend it with the project
  and overview variants.
- `src/index/syncIndex.ts` — `generateIndex` / `writeIndex` (one file today).
- `src/index/resolveIndexConflict.ts` — knows only `config.indexFile`.
- `src/adr/adrSchema.ts` — `AdrFrontmatterSchema`; `src/adr/checkAdrs.ts` — `CheckAdrsInput`.
- `src/check/repoCheck.ts` — the index stale check (lines 79–95) and the groups MR-4 added.
- `src/cli/commands/index.ts` — prints the written index.
- `src/runner/runSpec.ts` — `writeIndex(worktree, config)` callers (around lines 500, 661).
- `src/index/renderIndex.spec.ts`, `syncIndex.spec.ts`, `resolveIndexConflict.spec.ts` — patterns.

## Changes

- `adrSchema.ts` / `checkAdrs.ts`: the `projects` tag and its checks (the check input gets the
  configured project names, empty in single-map mode).
- `renderIndex.ts`: project index and root overview rendering; single-map text unchanged.
- `syncIndex.ts`: generate and write every index of the mode. `writeIndex` returns every written
  file (path, counts, changed) so `specrun index` can print one line per file. Keep the
  runner's calls working, so the runner keeps adding them to the commit with `git.addAll()`.
- `resolveIndexConflict.ts`: treat every generated index path as resolvable; stage only those.
- `repoCheck.ts`: per-project missing/stale checks in each project's group, the root index in the
  root group, MRD-10 warnings in the project's group.
- `index.ts`: one output line per written index in project mode.

## Done when

- `renderIndex.spec.ts`: project index lists only its features and tagged ADRs; overview lists
  projects (with and without index or summary) and only untagged ADRs. Single-map output is
  byte-identical (existing cases untouched).
- `syncIndex.spec.ts`: all indexes written; a project without map and tagged ADRs gets no file.
- `resolveIndexConflict.spec.ts`: a conflict in a project index is regenerated and staged; a
  conflict in another file stays.
- `checkAdrs.spec.ts`: unknown project name; `projects` in single-map mode.
- `repoCheck.spec.ts`: stale project index error, missing one warning, MRD-10 warning with the
  relative import path, and no warning when the import is present.
- `npm run check` green.
