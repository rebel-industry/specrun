# TG-4 — Living-docs hint last in reports; improve offer keyword

Phase 1 · Needs: TG-2 · Implements: TGD-11, TGD-12

Fix task from the review of 2026-12-01.

## Decisions

- **TGD-11** — The archive report's hint
  `Move behaviour that still holds into the living docs — the archive is hidden from search (.ignore).`
  prints **once**, after every indented detail line (history, removed worktree, forced, deleted
  branch, spec tags) and before the remote-branch and `Nothing was pushed` lines. Today
  `archiveLines` ends with it, so the `deleted branch` and `tagged spec/…` lines of TG-2 print
  under it, and `close --all` repeats it once per archived spec. Agreed close report:

```
Archived 010-tagging → docs/archive/010-tagging (commit 3f9c2a1)
  history.json: 7 task samples, 2 deviations
  removed worktree .specrun/worktrees/010-tagging and branch specrun/010-tagging
  tagged spec/010-tagging — undo the spec with: git revert -m 1 spec/010-tagging
Move behaviour that still holds into the living docs — the archive is hidden from search (.ignore).
Nothing was pushed — git push when main is ready.
```

- **TGD-12** — `insights/improve` gains the keyword `improve offer` (it owns the offer; TG-3
  dropped it from `specs/lifecycle` for the 8-keyword limit).

## Read first

- `src/cli/commands/archive.ts` — `archiveLines` (lines 11–26) and the `archive` command's output
  (line 45)
- `src/cli/commands/close.ts` — the reports of `close --all` and `close <spec>` (around lines
  210–242)
- `src/cli/commands/unshelve.ts` — `unshelveLines` (around lines 55–80)
- `src/cli/commands/archive.spec.ts`, `close.spec.ts`, `unshelve.spec.ts` — report assertions
- `docs/features/insights/improve.md` — frontmatter `keywords`

## Changes

- `src/cli/commands/archive.ts`: `archiveLines` no longer ends with the hint; export the hint as
  a constant (or a one-line helper) used by every caller. `archive` prints it after
  `archiveLines`.
- `src/cli/commands/close.ts`: `close <spec>` and `close --all` push the hint once, after the
  tag lines.
- `src/cli/commands/unshelve.ts`: the merging report pushes it after the tag lines, before the
  remote-branch line.
- `docs/features/insights/improve.md`: add keyword `improve offer`; add `010-tagging` to `specs:`;
  regenerate the index with `npx tsx src/cli/main.ts index`.

## Done when

- `close.spec.ts`: in a close report the hint line comes after the tag line and directly before
  `Nothing was pushed`; `close --all` with two specs prints the hint exactly once.
- `unshelve.spec.ts`: the merging report has the hint after the tag line.
- `archive.spec.ts`: `archive` still prints the hint, last.
- `specrun check` is green and `docs/INDEX.md` lists `improve offer` under `insights/improve`.
