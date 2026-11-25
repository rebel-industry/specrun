# MR-1 — Projects in the config

Phase 1 · Needs: — · Implements: MRD-1, MRD-7 (config part), MRD-16 (init part)

A repo can declare projects in `specrun.config.json`, and verify steps can name the projects they
belong to. This task adds the schema, its validation and the single resolver every later task
uses for project paths. Nothing consumes it yet, so behaviour doesn't change.

## Decisions

- **MRD-1** — `specrun.config.json` gets optional `projects`: an array of
  `{ name, root, summary?, featuresDir?, indexFile? }`. `name` is kebab-case
  (`^[a-z0-9]+(-[a-z0-9]+)*$`) and unique. `root` is a repo-relative folder. `featuresDir`
  defaults to `<root>/specrun/features` and `indexFile` to `<root>/specrun/INDEX.md`. Default
  `[]` means **single-map mode**, exactly today's behaviour. With at least one project the repo is
  in **project mode**. Roots may be nested. `featuresDir` and `indexFile` must be unique across
  projects, and no project `indexFile` may equal the root `indexFile`; a violation is a config
  error naming the key (`projects.<i>.featuresDir`). One function resolves projects with their
  defaults; nothing else derives the paths.
- **MRD-7 (config part)** — A verify step (`verify` and `verifyFinal`) gets optional
  `projects: [<name>]`; an unknown name is a config error. (Which steps run is MR-3.)
- **MRD-16 (init part)** — `specrun init --yes` doesn't ask about projects and keeps an
  existing `projects` key. (Interactive project editing is a later task.)

## Read first

- `src/config/configSchema.ts` — `ConfigSchema`, `VerifyStepSchema`, the `DEFAULT_*` constants;
  extend here.
- `src/config/configSchema.spec.ts` — pattern for schema tests (defaults, errors naming the key).
- `src/config/loadConfig.ts` — how zod issues become `path: message` lines (the key naming comes
  from the issue path, so use `ctx.addIssue` with a `path` in a `superRefine`).
- `src/config/configDiff.ts` — compares configs before and after a task; check that new optional
  keys (`projects`, step `projects`) don't break the diff or its tests.
- `src/cli/configWizard.ts` — `mergeConfig` (around line 246) already keeps keys it doesn't ask
  about.
- `src/cli/commands/init.spec.ts` — pattern for a case that an existing key survives init.

## Changes

- `src/config/configSchema.ts`: add `ProjectSchema` (strict object) and `projects` to
  `ConfigSchema` (default `[]`). Add optional `projects` (array of names, at least one entry when
  present) to `VerifyStepSchema`. Add a `superRefine` on the config for: unique names, unique
  resolved `featuresDir` and `indexFile` across projects, no project `indexFile` equal to the
  root `indexFile`, and every step's `projects` naming a configured project (in single-map mode,
  any step `projects` is an error `no projects are configured`). Compare normalized paths
  (forward slashes, no trailing slash).
- New `src/config/projects.ts` (+ `projects.spec.ts`): the resolver, e.g.
  `resolveProjects(config): ResolvedProject[]` returning `{ name, root, summary, featuresDir, indexFile }` with defaults applied and paths normalized, in config order. Also
  `isProjectMode(config): boolean`. The superRefine uses the same default logic; keep it in one
  place (e.g. a shared `projectPaths` helper in `projects.ts`, imported by the schema file
  without a cycle).
- `src/cli/commands/init.spec.ts`: one case that an existing `projects` key survives
  `specrun init` (re-run over an existing file).

## Done when

- `projects.spec.ts`: defaults derived from `root`; explicit overrides win; config order kept;
  `isProjectMode` false for `[]`.
- `configSchema.spec.ts`: invalid name, duplicate name, duplicate `featuresDir` / `indexFile`,
  project `indexFile` equal to the root one, unknown step project, and step `projects` without
  configured projects each fail with a message naming the key. Nested roots are accepted.
- A config without `projects` parses to exactly the same object as before plus `projects: []`.
  Existing config, configDiff and init tests pass unchanged.
- `npm run check` green.
