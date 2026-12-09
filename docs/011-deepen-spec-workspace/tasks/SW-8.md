# SW-8 — Shelve builds its worktree hint with worktreePath

Phase 1 · Needs: SW-5 · Implements: SWD-11

When shelve finds no workspace on the spec's branch, its hint suggests
`git worktree add <path> <branch>`. For a spec without a worktree, SW-5 built that path by hand
from the shared worktree's parent folder. It is the same folder `worktreePath(repoRoot, name)`
returns, but the copy hides that and breaks silently if the worktree layout changes. Use the
helper.

## Decisions

- **SWD-11** — shelve's hint path is `workspace.worktree ?? worktreePath(repoRoot, name)`.
  `worktreePath` stays in `src/git/worktree.ts` (SWD-1) and callers may import it; the hint text
  is unchanged.

## Read first

- `src/archive/shelveSpec.ts` — the `rel` computation before the `has no workspace on` error
  (around line 80) and its imports
- `src/git/worktree.ts` — `worktreePath`

## Changes

- `src/archive/shelveSpec.ts`: replace `join(dirname(sharedWorktreePath(repoRoot)), name)` with
  `worktreePath(repoRoot, name)` (import from `../git/worktree.js`); drop the `dirname` and
  `sharedWorktreePath` imports if nothing else uses them.

## Done when

- `grep -n "dirname\|sharedWorktreePath" src/archive/shelveSpec.ts` finds nothing.
- The existing shelve cases pass unchanged (they cover the recreate-worktree hint).
- `npm run check` is green.
