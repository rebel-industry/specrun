# <PX>-n — Update the <feature map and glossary>

Phase 1 · Needs: all · Implements: <PD>-n

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standards: the **feature-map** and **glossary** skills.

<!-- Keep only the sections of the docs the repo has: the feature map (<featuresDir>/README.md)
and/or the glossary (the `glossary` file of specrun.config.json). Title the task after them. -->

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec to `specs:` of every touched feature doc. A new feature gets a doc
  (status `draft`), an index row in the map README and a node in the diagram. Obey the detail rule
  of the feature-map skill. Only a human sets `verified`; keep the status you found.
- ADRs: add this spec's ADR ids to `adrs:` of every touched feature doc and keep its `keywords`
  current (**adr** skill).
- Glossary: apply exactly these term changes, agreed in <PD>-n — add only terms listed here:
  - <Term> — <definition> · Czech: <words> · Avoid: <words>
  - <Old term> → <New term> (rename; old word goes under Avoid)

## Read first

- `<featuresDir>/README.md` — index and diagram to update
- `<featuresDir>/<area>/<name>.md` — one entry per touched feature doc
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps
- `plugin/skills/glossary/SKILL.md` — entry format and rules

## Changes

- Update the touched feature docs (behaviour, code and test paths, `## Pitfalls` from deviations).
- Add new features: doc, index row, node.
- Update the glossary entries, `## Relationships` and `## Flagged ambiguities`.

## Done when

- `specrun check` is green.
- Every touched feature lists this spec under `specs:` and the spec's ADRs under `adrs:`.
- Every term change above is in the glossary; no other entry changed. A term the code ended up
  naming differently is reported as a deviation, not added as a second term.

<!-- In tasks.yaml this task is `needs: all`, size S, model default. -->
