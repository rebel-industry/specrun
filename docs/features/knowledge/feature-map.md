---
id: knowledge/feature-map
title: Feature map
status: draft
depends_on: []
code:
  - src/features/
  - src/check/
  - src/cli/commands/features.ts
  - src/cli/commands/check.ts
  - plugin/skills/feature-map/
tests:
  - src/features/checkFeatureMap.spec.ts
  - src/features/loadFeatureMap.spec.ts
  - src/features/mermaidNodes.spec.ts
  - src/check/repoCheck.spec.ts
  - src/cli/commands/features.spec.ts
  - src/cli/commands/check.spec.ts
  - src/features/featureRef.spec.ts
specs:
  - 002-feature-map
  - 003-feature-map-bootstrap
  - 006-epics
  - 007-monorepo-support
adrs:
  - monorepo-projects
keywords:
  - feature map
  - feature doc
  - specrun check
  - specrun features
  - keywords
  - bootstrap
  - projects
  - qualified id
---

# Feature map

## Purpose

Keeps a user-level description of what a product does, so agents and humans find the right code
and plan changes without reading the whole repo. The format lives in the feature-map skill.

## Capabilities

- A user can check the map: index, diagram, frontmatter, referenced paths, required sections and the features named by tasks.
- A user can run `specrun check` for the whole repo: feature map, ADRs and the generated index in one pass; `features check` stays as a shortcut.
- The check warns about feature docs without 3–8 keywords and fails on a feature that names an unknown ADR.
- The check lists problems per file and fails on errors; warnings are advice only.
- A repo without a feature folder is treated as having no map and the check passes.
- A user can ask for a map of an existing repo and get a bootstrap in phases, with drafts to verify.
- An agent or user can update the docs of the features a change touches, with the skill's rules.
- Docs can feed user documentation and test plans.
- In project mode every project has its own feature map; the check runs per project and prints a group per project, ADRs and the root index.
- Task features and cross-project `depends_on` use qualified ids `<project>:<area>/<name>`; the check names unknown projects and features and requires qualified task features.
- A map can be bootstrapped one project at a time.

## Expectations

- Every feature has an index row, a doc and a diagram node, and the reverse.
- Only a human marks a doc verified; new docs start as draft.
- The check fails when the index file differs from the freshly generated text and warns when it is missing.
- The check needs no external diagram tool.

## Pitfalls

- A feature doc without `keywords` stays valid but warns, so older maps keep passing.
- Adding the index setting to a repo makes the check warn until `specrun index` has run once.
- A qualified id in a repo without `projects` is an error.
- Project mode closes the check with a pluralized count (`1 error`), single-map mode keeps its old wording.

## Out of scope

- Judging whether a doc's content is true; the check validates structure and references.
