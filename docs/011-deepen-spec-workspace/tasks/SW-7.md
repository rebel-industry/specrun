# SW-7 — Update the feature map and CLAUDE.md layout

Phase 1 · Needs: all · Implements: SWD-10

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standard: the **feature-map** skill. There is no glossary in this repo.

## Decisions

- **SWD-10** — CLAUDE.md's layout gets
  `workspace/   spec workspace: location, branch, events file, run locks` (after `git/`).
  `docs/features/run/workspace.md` lists `src/workspace/specWorkspace.ts` under `code:` and its
  spec under `tests:` instead of `src/git/workspace*.ts`.
- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec (`011-deepen-spec-workspace`) to `specs:` of every touched feature
  doc: `run/workspace`, `run/orchestration`, `specs/lifecycle`, `specs/format`,
  `insights/review`. No new feature. Obey the feature-map skill's detail rule. Only a human sets
  `verified`; keep the status you found.
- User-visible changes worth a line in the feature docs (only if the doc's level of detail
  covers them): `run --all` refuses a spec whose custom branch already exists
  (`run/orchestration`); review and status show `specrun/all` for a spec of `run --all`
  (`insights/review`, `specs/format`).

## Read first

- `CLAUDE.md` — the `## Layout` block
- `docs/features/README.md` — index and diagram (no new node expected)
- `docs/features/run/workspace.md`, `docs/features/run/orchestration.md`,
  `docs/features/specs/lifecycle.md`, `docs/features/specs/format.md`,
  `docs/features/insights/review.md`
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- `CLAUDE.md`: add the `workspace/` line to the layout, aligned like its neighbours.
- `docs/features/run/workspace.md`: `code:` / `tests:` point at `src/workspace/` (SW-2 may
  already have done this; check), plus `specs:`.
- The other touched feature docs: `specs:`, and `code:` / `tests:` entries for files this spec
  added or removed. Add `## Pitfalls` lines from deviations if there are any.

## Done when

- `specrun check` is green.
- Every touched feature lists `011-deepen-spec-workspace` under `specs:`.
- `grep -rn "git/workspace\|activeSpecFiles" docs/features CLAUDE.md` finds nothing.
- `grep -rn 'specrun/\${' src --exclude=*.spec.ts` finds only `specBranch` in the module.
  Otherwise report it as a deviation.
