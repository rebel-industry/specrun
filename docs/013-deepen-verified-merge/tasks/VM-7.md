# VM-7 — Update the feature map and CLAUDE.md layout

Phase 3 · Needs: all · Implements: VMD-14

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standards: the **feature-map** and **adr** skills. No glossary in this repo.

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec to `specs:` of every touched feature doc. Obey the detail rule of the
  feature-map skill. Only a human sets `verified`; keep the status you found.
- **VMD-14** — ADR `session-driver` lists `013-deepen-verified-merge` under `specs:` (done while planning). No new ADR, no glossary. CLAUDE.md layout gains `merge/       verified merge: merge, resolve, verify, keep or undo; resolver adapters`. Feature docs `specs/lifecycle`, `run/orchestration`, `run/verify-commit`, `knowledge/index`, `specs/authoring`, `insights/review`, `insights/improve`: `code:` / `tests:` follow the moved files; lifecycle and orchestration describe the resolver contract (the session doesn't commit; specrun checks and commits).
- Behaviour to describe (user level): on close / unshelve the Claude Code session resolves and stages, specrun checks for markers and commits the merge (subject `Merge <ref> into <target>`, body naming the resolved files, commit trailers); a session's own commit of exactly that merge is accepted, anything else is undone. In `run --all` an abort while waiting for the verify lock leaves the shared worktree untouched (exit 130).
- Add `session-driver` to `adrs:` of `run/orchestration` and `specs/lifecycle` if missing.

## Read first

- `docs/features/README.md` — index and diagram (check whether anything changes; likely not)
- `docs/features/specs/lifecycle.md`, `run/orchestration.md`, `run/verify-commit.md`, `knowledge/index.md`, `specs/authoring.md`, `insights/review.md`, `insights/improve.md`
- `CLAUDE.md` — `## Layout`
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- Update the touched feature docs (behaviour, `code:` / `tests:` paths for `src/merge/`, `src/cli/claudeCodeSession.ts`, `src/cli/claudeCodeResolver.ts` and their specs; deleted `src/runner/resolveMerge.ts`, `src/cli/conflictSession.ts`, `src/archive/conflictPrompt.ts` removed; `## Pitfalls` from deviations).
- CLAUDE.md layout line for `merge/` (after `git/`, or after `workspace/` when 011 added it).

## Done when

- `specrun check` is green.
- Every touched feature lists this spec under `specs:`; no feature doc names a deleted file.
