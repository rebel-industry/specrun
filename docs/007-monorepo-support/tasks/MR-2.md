# MR-2 — Projects of specs and tasks

Phase 1 · Needs: MR-1 · Implements: MRD-3 (id format), MRD-4, MRD-5 (model part), MRD-6

A spec and its tasks can name the projects they touch in `tasks.yaml`. This task adds the schema,
validation at load time, a parser for qualified feature ids, and the functions that answer
"which projects does this task / spec touch". Later tasks (verify, check, CLI, prompt) use them.

## Decisions

- **MRD-3 (id format)** — A qualified id is `<project>:<area>/<name>` (separator `:`). In project
  mode, task `features` must be qualified. (The check that enforces this is MR-4; this task only
  provides the parser.)
- **MRD-4** — `tasks.yaml` gets optional top-level `projects: [<name>]` and an optional per-task
  `projects: [<name>]`. When the spec loads in project mode, an unknown name is a `spec-invalid`
  error naming the configured projects. A task's `projects` and the project of each qualified task
  feature must be within the spec's `projects` when the spec names any (`spec-invalid`). In
  single-map mode, any `projects` in `tasks.yaml` is a `spec-invalid` error
  `no projects are configured in specrun.config.json`.
- **MRD-5 (model part)** — In project mode a spec without `projects` stays valid and means
  **all projects**. (The warnings and the `—` display are MR-4 and MR-6.)
- **MRD-6** — A task's projects are its own `projects` when non-empty. Otherwise they are the
  distinct projects of its qualified `features`. Otherwise the spec's `projects`. Otherwise
  **all** (represented as `null`). Lists are ordered as in the config. A spec's projects are its
  `projects`, or all (`null`) when empty.

## Read first

- `src/spec/specSchema.ts` — `TaskSchema`, `SpecFileSchema`, `SpecSchema` transform and the
  `SpecTask` / `Spec` types; add `projects` to both levels and carry it through the transform.
- `src/spec/loadSpec.ts` — `loadSpec` (lines 39–120); validation that needs the config goes
  here, with the same `SpecrunError('spec-invalid', …)` style as the existing checks.
- `src/spec/loadSpec.spec.ts` — pattern for load tests (temp repo, config, error messages).
- `src/features/featureSchema.ts` — `FEATURE_ID_PATTERN` and the kebab parts to reuse.
- `src/config/projects.ts` (from MR-1) — the project resolver and `isProjectMode`.

## Changes

- `src/spec/specSchema.ts`: optional `projects` (array of non-empty strings, default `[]`) on the
  file and on each task; keep it in the transformed `Spec` and `SpecTask` (optional in
  `SpecTask`'s type like `features`, so hand-built test tasks needn't spell it out).
- New `src/features/featureRef.ts` (+ spec): parse a feature reference into
  `{ project: string | null, id: string }` for `bro:editor/classes` and `editor/classes`;
  invalid input returns null. Export the qualified pattern next to `FEATURE_ID_PATTERN`'s style.
- `src/spec/loadSpec.ts`: the MRD-4 validation, using the config passed to `loadSpec`. List the
  configured project names in the error details.
- New `src/spec/specProjects.ts` (+ spec): `specProjects(spec): string[] | null` and
  `taskProjects(spec, task, config): string[] | null` per MRD-6. Order by config order; ignore
  unqualified features when deriving.

## Done when

- `loadSpec.spec.ts`: unknown spec project, unknown task project, task project outside the
  spec's projects, qualified feature of a project outside the spec's projects, and `projects` in
  single-map mode each throw `spec-invalid` with the quoted messages. A project-mode spec without
  `projects` loads.
- `specProjects.spec.ts`: each MRD-6 fallback step, config ordering, `null` for all.
- `featureRef.spec.ts`: qualified, local and invalid references.
- Existing spec tests pass unchanged; `npm run check` green.
