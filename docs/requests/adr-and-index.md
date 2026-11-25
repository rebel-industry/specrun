# Request: ADRs, keywords and a generated index

Refined with the product owner on 2026-11-25 in a planning session of the-game
(`specrun plan -n task-manager`). Every decision below is settled; plan the spec from it, research
the code, don't reopen the decisions unless something in the code contradicts them.

## Why

The-game will be the largest project the owner has worked on, and agents write the code. The
agent must find its way around a large project cheaply: know what exists without a tool call,
open only the 2–3 relevant documents, and understand earlier decisions. Today:

- Decisions are scattered: per-spec decision logs (`D-*` in each README, ~2 700 lines over 9
  archived specs) plus a few ADRs in `gdd/crpg-gdd/06-decisions/` — two of which share the
  number `0002`.
- There is no single entry point to "what does the product do and why".

The first idea was a task manager (GitLab issues, or epics/tasks in Brotool's MongoDB over MCP)
with "living epics". The refinement ended at evolving specrun instead.

## Decisions

| ID   | Topic               | Decision                                                                                                                                                                                                                                                                  |
| ---- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R-1  | Storage             | Markdown + YAML frontmatter in git. Rejected: GitLab issues (API only, network, not next to code), Brotool + MongoDB + MCP (not greppable, not branch-aware — a worktree run would write shared DB state; runner would depend on a server).                               |
| R-2  | Tool                | Evolve specrun; no new tool. Runner, plan, review and stats stay.                                                                                                                                                                                                         |
| R-3  | Naming              | Keep **spec**. No "epic", no epic → spec hierarchy (a feature spanning several specs is rare and assigning specs to epics is overhead the owner doesn't want). Follow-up work is always a new spec.                                                                       |
| R-4  | Roles               | **Feature map** = current state (living, per feature). **Spec** = frozen record of one change (request, analysis, decisions); after close it changes only by a `## Later changes` line pointing to the later spec. **ADR** = cross-cutting decisions with status.         |
| R-5  | ADR scope           | Two levels: decisions reaching beyond one spec (architecture, formats, conventions) are ADRs; small ones stay in the spec's decision log.                                                                                                                                 |
| R-6  | ADR location and id | `adrDir` in `specrun.config.json`, default `specrun/adr/`, one file per ADR. **Id = kebab-case slug = file name**, no sequence numbers — parallel specs in worktrees would collide on numbers.                                                                            |
| R-7  | ADR lifecycle       | `proposed` → `accepted` / `rejected`; `accepted` → `superseded` (with `superseded_by`). Agents create ADRs as `proposed`, in planning or in any task. Rejected ADRs stay, so agents don't propose them again.                                                             |
| R-8  | ADR review          | Part of `specrun review`: the proposed ADRs on the spec branch are shown next to the deviations — accept / edit / reject; a rejection may add a fix task. `specrun close` refuses while an ADR of the spec is still `proposed`.                                           |
| R-9  | Keywords            | Frontmatter `keywords:` (3–8, chosen by the agent) on **feature docs and ADRs** only, not on specs (reached via `specs:`). Missing keywords on a feature doc are a warning, not an error, so existing maps of other repos keep passing.                                   |
| R-10 | Index               | One generated file (default `specrun/INDEX.md`): a Features section and a Decisions section, one line per item — id, (status for ADRs), keywords, one-sentence summary. Imported in the repo's `CLAUDE.md` so it's in every session; split later past ~200 lines.         |
| R-11 | Index upkeep        | `specrun index` writes it; the runner regenerates it before each task commit (like `PROGRESS.md`); the check reports a stale index.                                                                                                                                       |
| R-12 | Feature doc links   | Feature docs get `adrs:` (ADR ids) next to the existing `specs:`. An agent goes index → feature doc → `specs:` / `adrs:` for the why.                                                                                                                                     |
| R-13 | Validation          | Extend the existing check (`specrun features check`, or a renamed umbrella if that reads better — decide in the spec): ADR frontmatter, unknown ADR / spec references, `superseded_by` target exists and is not itself rejected, stale index, missing keywords (warning). |
| R-14 | Agent guidance      | A plugin skill `adr` (format, template, when an ADR is warranted, how to supersede), referenced from `refine`, `write-spec`, `plan`, the run protocol and `feature-map` (keywords, `adrs:`). The `feature-map` bootstrap fills keywords.                                  |

## Formats (agreed)

```markdown
---
id: yaml-export
title: Export is a YAML folder
status: accepted # proposed | accepted | rejected | superseded
date: 2026-11-23
keywords: [export, yaml, snapshot]
specs: [006-export-and-simulator]
superseded_by: # ADR id, only when superseded
---

# Export is a YAML folder

## Context

## Options considered

## Decision

## Consequences
```

```
specrun/INDEX.md (generated — don't edit)
## Features
characters/abilities  Abilities  [ability, cost, targeting]  What a character does for AP …
## Decisions
yaml-export  accepted  [export, yaml]  The Export is an immutable YAML folder
```

`specrun close` with an open ADR:

```
✗ Cannot close 011-quests: 1 ADR still proposed (quest-state-machine).
  Run `specrun review 011-quests` first.
```

## Out of scope

- An epic level or any spec grouping; a task manager UI; GitLab or Brotool integration.
- Living specs — current state belongs to the feature map (R-4).
- Migrating the-game: that is the follow-up spec `010-task-manager` in the-game (bootstrap the
  feature map from code + the 9 archived specs, extract cross-cutting decisions into ADRs for
  review, move `gdd/crpg-gdd/06-decisions/` there, import `INDEX.md` in `CLAUDE.md`).
- Keyword-weighted search tooling; the index plus grep is enough for now.
