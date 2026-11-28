# IM-2 — Split the improve skill and add the focus hint

Phase 1 · Needs: — · Implements: IMD-10 · Features: `specs/authoring`

The exploration rules of the `improve-codebase-architecture` skill become a file of their own that an unattended session can use later, and the skill learns the focus hint specrun hands over.

## Decisions

- **IMD-10** (Focus hint in the skill) — `improve-codebase-architecture` gets a third way to scope: a **focus hint** (a list of specs and a git range handed over by specrun) says where to look for hot spots first; it neither replaces the hot-spot search nor limits it. The exploration part moves to `EXPLORE.md` next to `SKILL.md`, worded so an unattended session can follow it too (no questions, no report, no sub-agent); `SKILL.md` refers to it and keeps the interactive parts.

## Read first

- `plugin/skills/improve-codebase-architecture/SKILL.md` — §1 Explore is what moves; §2–4 stay
- `plugin/skills/codebase-design/SKILL.md` + its `DEEPENING.md` — pattern for a skill with companion files
- `src/plugin/templates.spec.ts` lines 98–115 — skill checks

## Changes

- New `EXPLORE.md` next to `SKILL.md`: what to read first, finding hot spots (git log, `specrun stats --json`, `specrun deviations --json`), project-mode scope, the friction questions, the deletion test, ADR and glossary rules. No instructions to ask, write a report, spawn a sub-agent or hand off.
- `SKILL.md` §1: refer to `EXPLORE.md`; keep spawning the sub-agent here (hand it `EXPLORE.md`, scope and terms). Scoping bullets: named direction (as today) · focus hint (new, IMD-10) · otherwise hot spots.
- The frontmatter (`disable-model-invocation`, description) is unchanged. No version bump.

## Done when

- A test in `src/plugin/templates.spec.ts`: `EXPLORE.md` exists, `SKILL.md` links it and mentions the focus hint.
- No rule of the old §1 is lost: each is in `EXPLORE.md` or `SKILL.md`.
