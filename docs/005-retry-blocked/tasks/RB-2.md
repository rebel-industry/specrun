# RB-2 — Restore parked work and delete its ref (git)

Phase 1 · Needs: — · Implements: RBD-6 (git part), RBD-9 (git part)

The git runner gets two operations the retry logic (RB-4) needs: apply a parked commit's change
onto the current HEAD, and delete a ref. Only `src/git/` changes. Nothing calls them yet.

## Decisions

- **RBD-6** (git part) — restoring applies the parked commit's change (parent → commit) onto the
  current HEAD with a 3-way merge into the worktree, unstaged. A plain run aborts on conflict
  (tree clean again). With `--retry-blocked` the conflict markers stay in the tree.
- **RBD-9** (git part) — after a task commit the runner deletes
  `refs/specrun/parked/<spec>/<task>` if it exists.
- SRD-22 parking stays unchanged. The parked commit's parent is HEAD at block time, which may be
  older than the current HEAD.

## Read first

- `src/git/git.ts` — the `Git` interface (lines 40–75) and `parkChanges` (lines 207–216); the
  `cherryPick` implementation (from line 279) is the pattern for a git command that can
  conflict and must be aborted cleanly
- `src/git/git.spec.ts` — the parking test and its temp-repo setup, the pattern for the new tests

## Changes

- `Git.restoreParked(ref, onConflict)` with `onConflict: 'abort' | 'keep'`, returning
  `{ ok: true; conflicts: string[] }` or `{ ok: false; conflicts: string[] }`:
  - requires a clean tree;
  - applies `ref^..ref` onto the worktree with a 3-way merge, e.g.
    `git cherry-pick --no-commit <ref>` followed by unstaging, or
    `git diff --binary ref^ ref | git apply --3way`, whichever covers untracked files and binary
    content;
  - leaves the result unstaged (the index equals HEAD afterwards, as SRD-42 expects) and HEAD
    unmoved;
  - no conflicts → `{ ok: true, conflicts: [] }`;
  - `abort` → resets and cleans the tree and returns `{ ok: false, conflicts }`;
  - `keep` → leaves the markers, clears any cherry-pick state so later commits work, and returns
    `{ ok: true, conflicts }`.
- `Git.deleteRef(ref: string): Promise<void>` — no error when the ref doesn't exist.
- `Git.refExists(ref: string): Promise<boolean>` if the restore or cleanup needs it.

## Done when

- `git.spec.ts` covers, in a real temp repo:
  - restore onto the same HEAD: tracked edits, a new untracked file and a deleted file come
    back, index equals HEAD, HEAD unmoved;
  - restore onto a HEAD that moved with an unrelated commit: applies cleanly;
  - conflicting HEAD with `abort`: tree clean, `ok: false`, the conflicting path listed, the ref
    unchanged;
  - conflicting HEAD with `keep`: markers in the file, `ok: true`, path listed, and a following
    `commitAll`-style commit succeeds;
  - `deleteRef` on an existing and on a missing ref.
- The existing `parkChanges` tests pass unchanged.
- `npm run check` is green.
