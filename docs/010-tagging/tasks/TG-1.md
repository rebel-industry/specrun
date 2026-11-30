# TG-1 — Merge commit and spec tag in mergeInto

Phase 1 · Needs: — · Implements: TGD-1, TGD-2, TGD-3, TGD-4, TGD-5, TGD-6, TGD-7, TGD-8 (progress
text)

Every close (`close <spec>`, `close --all`, merging `unshelve`) runs through `mergeInto`. After
this task it always leaves a merge commit and tags it `spec/<spec>`, so a spec can be undone with
`git revert -m 1 spec/<spec>`. The report lines for the tags are TG-2.

## Decisions

- **TGD-1** — `mergeInto` (close, close --all, merging unshelve) always merges with
  `git merge --no-ff --no-edit` (git's default message `Merge branch '<branch>'`); it never
  fast-forwards. `MergeResult.merge` becomes `'already' | 'merge-commit'`; the `merge` progress
  step loses `fastForward`. The base merge of `run --all` is unchanged.
- **TGD-2** — When HEAD was an ancestor of the branch before the merge, the merge commit's tree is
  the branch tip's: no verify steps and no wait for the verify lock (`verify: null`), as for the
  fast-forward before. Otherwise unchanged: verify lock, conflict resolution, verify steps; red
  keeps the merge and throws.
- **TGD-3** — A **spec tag** is a lightweight, local tag `spec/<spec>` (spec folder name, e.g.
  `spec/010-tagging`) on the merge point (TGD-4). It is set after the merge (and its verify)
  succeeded and before archiving: one per spec — `close <spec>` and a merging `unshelve` tag their
  spec, `close --all` tags every spec that ran on `specrun/all`, all on the same commit. A failed
  or red merge sets no tag.
- **TGD-4** — The commit to tag is the oldest commit on HEAD's first-parent chain that contains
  the branch tip: the merge commit the close just made, or — when the branch was already merged
  (`merge: 'already'`: a close run again after a red verify, a merge by hand) — the commit where
  the branch entered the target's first-parent history (a merge commit, or the branch tip itself
  after a fast-forward by hand).
- **TGD-5** — A tag `spec/<spec>` that already points at the merge point is kept as is (reported
  as tagged). One pointing elsewhere is moved there (`git tag -f`); the report names the commit it
  was at. Close never refuses because of a tag.
- **TGD-6** — New key `tagOnClose` (boolean, default `true`) in `specrun.config.json`. `false`:
  still the merge commit (TGD-1), no tag. `specrun init` doesn't ask for it; re-running init keeps
  a value already in the file.
- **TGD-7** — Tags are never pushed (close still pushes nothing). `shelve` and
  `unshelve --no-merge` set no tag.
- **TGD-8** (progress part) — Progress: `merging <branch> into <into>: <n> commit(s), merge commit`.

## Read first

- `src/git/git.ts` — the `Git` interface (lines 25–100: `merge`, `isAncestor`, `refExists`) and
  `merge` (around line 338); where the new helpers go
- `src/git/git.spec.ts` — lines 1–100: real-repo harness to copy for the helper tests
- `src/archive/closeSpec.ts` — `CloseStep`, `MergeResult` (lines 64–85), `closeSpec`'s call
  (around line 216), `MergeTarget` and `mergeInto` (lines 233–330)
- `src/archive/closeAll.ts` — `closeAll`'s `mergeInto` call (around line 111)
- `src/archive/unshelveSpec.ts` — the `mergeInto` call (around line 367)
- `src/config/configSchema.ts` — `ConfigSchema` (lines 97–140), next to `improveAfterRun`
- `src/archive/closeSpec.spec.ts` — the fast-forward case (line 104) and the merge-commit cases;
  `closeAll.spec.ts` line 71; `unshelveSpec.spec.ts` merging cases
- `src/cli/commands/close.ts` — `progressLine` (line 50), which reads `fastForward`

## Changes

- `src/git/git.ts`:
  - `merge` gains mode `'no-ff'` → `git merge -q --no-ff --no-edit <branch>`; `'ff-only'` and
    `'merge'` stay for `runAll`.
  - A helper returning the commit a tag points at (`refs/tags/<name>`, peeled to the commit), or
    null when there is none.
  - A helper setting a lightweight tag on a commit, moving an existing one (`git tag -f`).
  - A helper returning the merge point of a branch in HEAD (TGD-4). Semantics are binding, the
    git commands are yours; it must also be right after a fast-forward by hand followed by more
    commits on the target.
- `src/archive/closeSpec.ts`:
  - `MergeTarget` gains the spec names to tag (`specs`).
  - `mergeInto` always merges with `'no-ff'`; the former `fastForward` check only decides whether
    the verify lock and verify steps run (TGD-2). `merge` is `'merge-commit'` after a merge.
  - After the merge and a green verify — also when the branch was `'already'` merged — and when
    `config.tagOnClose` is true, it finds the merge point and sets `spec/<spec>` for every name
    in `specs` (TGD-5 for an existing tag).
  - `MergeResult` gains `tags`: one entry per tag set, with the tag name, the commit and the
    commit it was moved from (null when new or already there); `[]` with `tagOnClose: false`.
    Update the `verify` doc comment (no more fast-forward).
  - `CloseStep` `merge` drops `fastForward`; `MergeResult.merge` drops `'fast-forward'`.
  - `closeSpec` passes `[name]`; `closeAll` passes its members; `unshelveSpec` passes its spec.
- `src/config/configSchema.ts`: `tagOnClose: z.boolean().default(true)` with a one-line comment
  citing TGD-6.
- `src/cli/commands/close.ts` `progressLine`: the merge step always says `merge commit` (TGD-8).

## Done when

- `git.spec.ts`: `'no-ff'` makes a merge commit where a fast-forward was possible; the tag helpers
  read none, set and move a lightweight tag (`git cat-file -t` is `commit`); the merge point is
  the merge commit after a no-ff merge with later commits on top, and the branch tip after a hand
  fast-forward with later commits on top.
- `closeSpec.spec.ts`:
  - the former fast-forward case now expects `merge: 'merge-commit'`, a two-parent HEAD~ before
    the archive commit, `verify: null` and no verify step run;
  - a diverged merge is verified as before and tagged on the merge commit; the archive commit
    comes after the tag;
  - a red verify sets no tag; a close run again afterwards (`'already'`) tags the merge commit;
  - an existing `spec/<spec>` elsewhere is moved and reported with its old commit;
  - `tagOnClose: false` merges with a merge commit and sets no tag (`tags: []`).
- `closeAll.spec.ts`: every member gets its tag on the one merge commit.
- `unshelveSpec.spec.ts`: a merging unshelve tags the spec; `--no-merge` tags nothing.
- `configSchema.spec.ts`: the defaults `toEqual` gains `tagOnClose: true` (expected change).
- Expected changes: `merge: 'fast-forward'` in `closeSpec.spec.ts` (lines 108, 452) and
  `closeAll.spec.ts` (line 71); the progress text `fast-forward` in `close.spec.ts` (lines 59, 61)
  and the `progressLine` cases. Everything else in these specs stays unchanged, including the
  conflict, index-conflict and verify-lock cases.
- `npx vitest run src/runner/runAll.spec.ts` stays green unchanged.
