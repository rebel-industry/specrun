---
id: setup/config
title: Configuration and init
status: draft
depends_on: []
code:
  - src/config/
  - src/cli/commands/init.ts
  - src/cli/configWizard.ts
  - src/config/globalConfig.ts
  - src/cli/wizard/
  - src/cli/wizard/afterRun.ts
  - src/cli/wizard/prettier.ts
tests:
  - src/config/configSchema.spec.ts
  - src/config/loadConfig.spec.ts
  - src/cli/commands/init.spec.ts
  - src/config/globalConfig.spec.ts
  - src/config/projects.spec.ts
  - src/cli/wizard/detectProjects.spec.ts
  - src/cli/wizard/docsScaffold.spec.ts
specs:
  - 004-multi-account
  - 005-retry-blocked
  - 006-epics
  - 007-monorepo-support
  - 008-improve
  - 009-context-and-turns
  - 010-tagging
adrs:
  - monorepo-projects
keywords:
  - specrun.config.json
  - init
  - verify steps
  - adrDir
  - indexFile
  - projects
  - monorepo
  - improveEvery
---

# Configuration and init

## Purpose

Lets a user set up a repository for specrun and tune how runs behave from one file. Design:
[SRD-19, SRD-28](../../v1/README.md).

## Capabilities

- A user can create the configuration interactively; answers are prefilled from the existing file and unknown keys are kept.
- A user can create the configuration with detected defaults and no questions.
- init can try the configured check right away.
- A user can define the check steps, a setup command, files to copy into worktrees and whether to use worktrees.
- A user can tune usage thresholds, models per task class, turn limit, fix rounds, retries after transient errors, size ranges (XL tasks also a compaction window), spec folder and commit trailers.
- A user can keep a global configuration in the home folder, shared by all repos, that defines Claude accounts; a repo can tune usage thresholds per account. See [run/accounts](../run/accounts.md).
- A user can set where ADRs live (`adrDir`) and where the generated index is written (`indexFile`); both are repo-relative and have defaults.
- An invalid configuration fails with a message naming the key.
- A user can declare `projects` (name, root, optional summary, feature map folder and index file) to put a monorepo in project mode; without them the repo stays in single-map mode.
- A check step can be limited to some projects with the step key `projects`; a step without it always runs.
- In a repo that uses Prettier, init asks once how Prettier treats the documents specrun generates: write `<specsDir>/.prettierrc` with specrun's style, add `<specsDir>/` and the generated index files outside it (the root one and each project's) to `.prettierignore`, or leave it alone; an existing `.prettierrc` is never overwritten. Non-interactive init writes nothing for it.
- Re-running init shows a section menu (workspace, verify steps, docs, projects, limits, after a run, and Prettier in a repo that uses it) and changes only the section picked.
- A user can add, edit, reorder and remove check steps in init, including final steps that run once per spec.
- A user can add projects in init: folders that look like apps are detected and proposed with their check commands, and each project's feature map is scaffolded.
- A user can switch the feature map and the glossary on or off in init; scaffolding is created and deleting it is confirmed.
- A user can turn the spec tag set by close off with `tagOnClose` (default on).
- A user can set `improveEvery` (merged specs between improve offers, or never) and `improveAfterRun`, and ask for them and the finish chime in the init section "After a run".

## Expectations

- Only the check steps are required; every other key has a default.
- init never overwrites an existing file without being forced.
- Task-size ranges only record overruns; they are never enforced.
- The after-a-run keys are written only when they differ from the default or are already in the file.

## Pitfalls

- A per-account threshold naming an account missing from the global configuration only produces a warning, and only when the global configuration defines accounts.

- A new config defaults the spec folder to a different name than an existing one without the key.
- In project mode the root feature map is ignored; `specrun check` warns about it.
- A change to only a step's `projects` is not reported as a changed step by the config diff.
- Removing a project in init leaves its feature map folder on disk.
