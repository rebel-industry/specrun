# TG-2 — Close and unshelve report the merge and spec tags

Phase 1 · Needs: TG-1 · Implements: TGD-8

TG-1 made every close set spec tags and return them in the merge result. This task shows them in
the reports of `close <spec>`, `close --all` and a merging `unshelve`, with the command that undoes
the spec.

## Decisions

- **TGD-8** — Progress: `merging <branch> into <into>: <n> commit(s), merge commit`. Report, after
  the archive and deleted-branch lines, one line per tag:
  `  tagged spec/<spec> — undo the spec with: git revert -m 1 spec/<spec>`, or for a moved tag
  `  moved tag spec/<spec> from <sha7> — undo the spec with: git revert -m 1 spec/<spec>`. No line
  with `tagOnClose: false`. Same lines in `close`, `close --all` and a merging `unshelve`.
- **TGD-5** — A tag `spec/<spec>` that already points at the merge point is kept as is (reported
  as tagged). One pointing elsewhere is moved there (`git tag -f`); the report names the commit it
  was at.
- Agreed mockup (README §3 UI/UX):

```
merging specrun/010-tagging into main: 7 commit(s), merge commit
archiving 010-tagging …
Closed 010-tagging: merged specrun/010-tagging into main (merge-commit, 7 commit(s))
Archived 010-tagging → docs/archive/010-tagging (commit 3f9c2a1)
  history.json: 7 task samples, 2 deviations
  removed worktree .specrun/worktrees/010-tagging and branch specrun/010-tagging
  tagged spec/010-tagging — undo the spec with: git revert -m 1 spec/010-tagging
```

## Read first

- `src/cli/commands/close.ts` — `merged`, `warningLines` (lines 77–95) and the report of `close`
  and `close --all` (lines 195–225)
- `src/cli/commands/unshelve.ts` — the report of a merging unshelve (lines 55–75)
- `src/archive/closeSpec.ts` — `MergeResult` and its tag entries (added by TG-1; its notes name
  them)
- `src/cli/commands/close.spec.ts` — lines 50–95: the report assertions to extend
- `src/cli/commands/unshelve.spec.ts` — the merging case to extend

## Changes

- `src/cli/commands/close.ts`: an exported helper turning a merge result's tags into the report
  lines of TGD-8 (`sha7` = the first 7 characters of the commit the tag was moved from), shared
  like `merged`. `close <spec>` appends them after the deleted-branch line; `close --all` after
  the removed worktree/branch line.
- `src/cli/commands/unshelve.ts`: the same lines after the deleted-branch line, before the
  remote-branch and "Nothing was pushed" lines.

## Done when

- `close.spec.ts`: a close prints the `tagged spec/<spec> — undo the spec with: …` line last of
  the close lines; `close --all` prints one line per spec; a moved tag prints the "moved tag …
  from sha7" form; with `tagOnClose: false` no tag line appears.
- `unshelve.spec.ts`: a merging unshelve prints the tag line; `--no-merge` doesn't.
- Existing report assertions stay unchanged except the tag lines they now gain.
