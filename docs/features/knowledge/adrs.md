---
id: knowledge/adrs
title: Architecture decision records
status: draft
depends_on:
  - knowledge/feature-map
code:
  - src/adr/
  - plugin/skills/adr/
tests:
  - src/adr/loadAdrs.spec.ts
  - src/adr/checkAdrs.spec.ts
  - src/adr/proposedAdrs.spec.ts
specs:
  - 006-epics
  - 007-monorepo-support
adrs:
  - monorepo-projects
keywords:
  - ADR
  - decision record
  - adrDir
  - proposed
  - superseded
  - close refusal
  - projects
---

# Architecture decision records

## Purpose

Keeps decisions that outlive one spec findable and binding, so later specs and agents don't
contradict them unknowingly. The format lives in the adr skill.

## Capabilities

- A user or agent can record a decision as an ADR file with status, keywords and the specs it came from.
- Agents only propose ADRs; a human accepts or rejects them, in the review session.
- An accepted ADR can be superseded by a newer one that names it.
- A user can check ADRs: file format, sections, ids, supersession links and status rules.
- Closing or unshelving a spec is refused while it still has proposed ADRs, unless forced, which warns.
- A feature doc can list the ADRs that shape it.
- In project mode an ADR can name the projects it applies to; an ADR without projects is global and listed in the root index.

## Expectations

- specrun reads ADRs and never creates them.
- A repo without the ADR folder behaves as before.
- A rejected ADR stays on record and is not proposed again.

## Out of scope

- Migrating the decision logs of earlier specs into ADRs.
