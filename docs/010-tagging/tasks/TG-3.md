# TG-3 — Update the feature map and docs

Phase 1 · Needs: all · Implements: TGD-10

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standard: the **feature-map** skill.

## Decisions

- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add this spec to `specs:` of every touched feature doc. Obey the detail rule of the
  feature-map skill. Only a human sets `verified`; keep the status you found.
- **TGD-10** — Dated notes `(2026-11-30)` on SRD-30, SRD-32 and SRD-36 in `docs/v1/README.md`; the
  repo `README.md` (close sections, command table, config table row `tagOnClose`); feature docs
  `specs/lifecycle` and `setup/config`. No ADR — it extends the SRD rows of close.
- What changed (from TGD-1–TGD-8): every close, `close --all` and merging `unshelve` merges with
  `--no-ff` (a merge commit, never a fast-forward; a former fast-forward has no verify); after a
  successful merge it sets a lightweight local tag `spec/<spec>` on the commit where the branch
  entered the target's first-parent history (also when the branch was already merged), moving an
  existing tag of that name; the report prints
  `tagged spec/<spec> — undo the spec with: git revert -m 1 spec/<spec>`; `tagOnClose` (default
  `true`) turns the tag off; tags are never pushed; shelve and `unshelve --no-merge` don't tag.
  Squash merges are deliberately not used (TGD-9: review and improve read per-task commits).

## Read first

- `docs/features/specs/lifecycle.md` — the expectation "A fast-forward is used when possible …"
  to replace, capabilities to extend
- `docs/features/setup/config.md` — config capabilities
- `docs/features/README.md` — index (only if a summary changes)
- `docs/v1/README.md` — rows SRD-30, SRD-32, SRD-36 (`grep -n "^| SRD-3[026]"`)
- `README.md` — "Closing a spec" (around line 391), the command table rows of close (around line
  383), the config table (around line 290)
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- `specs/lifecycle`: capability for the spec tag and rollback; replace the fast-forward
  expectation; add `010-tagging` to `specs:`; keyword `tag`.
- `setup/config`: `tagOnClose`; add `010-tagging` to `specs:`.
- `docs/v1/README.md`: append a `(2026-11-30)` note to SRD-30, SRD-32 and SRD-36.
- `README.md`: close docs, command table, config table row `tagOnClose` (`true`).

## Done when

- `specrun check` is green.
- Every touched feature lists `010-tagging` under `specs:`.
- `grep -n "fast-forward" README.md docs/features/specs/lifecycle.md` finds no claim that close
  fast-forwards.
