---
id: knowledge/index
title: Generated index
status: draft
depends_on:
  - knowledge/feature-map
  - knowledge/adrs
code:
  - src/index/
  - src/cli/commands/index.ts
tests:
  - src/index/renderIndex.spec.ts
  - src/index/syncIndex.spec.ts
  - src/index/resolveIndexConflict.spec.ts
  - src/cli/commands/index.spec.ts
specs:
  - 006-epics
keywords:
  - index
  - specrun index
  - INDEX.md
  - indexFile
  - keywords
  - merge conflict
---

# Generated index

## Purpose

Gives agents one file to grep for features and decisions by keyword, so they find the right docs
without reading the whole repo.

## Capabilities

- A user can generate the index with `specrun index`; it lists every feature and ADR with keywords.
- The runner keeps the index current in each task commit.
- A merge conflict in the index is resolved by regenerating it.
- The check reports an index that is missing or out of date.
- The index can be imported into `CLAUDE.md` so every session starts with it.

## Expectations

- The index is generated, never edited by hand, and excluded from formatters.
- One generator produces the text; every writer and the check use it.
- A repo with no feature map and no ADRs gets no index file.

## Pitfalls

- An index conflict combined with other conflicts only regenerates the index; the rest is still resolved as usual.
