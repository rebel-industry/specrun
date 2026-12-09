---
id: specs/lifecycle
title: 'Spec lifecycle: archive, close, shelve'
status: draft
depends_on:
  - specs/format
  - run/workspace
  - run/verify-commit
  - insights/run-log
code:
  - src/archive/
  - src/cli/commands/archive.ts
  - src/cli/commands/close.ts
  - src/cli/claudeCodeResolver.ts
  - src/cli/claudeCodeSession.ts
  - src/merge/verifiedMerge.ts
  - src/merge/resolver.ts
  - src/merge/conflictPrompt.ts
  - src/cli/settle.ts
  - src/cli/commands/shelve.ts
  - src/cli/commands/unshelve.ts
tests:
  - src/archive/archiveSpec.spec.ts
  - src/archive/closeSpec.spec.ts
  - src/archive/closeAll.spec.ts
  - src/cli/afterRun.spec.ts
  - src/archive/shelveSpec.spec.ts
  - src/archive/unshelveSpec.spec.ts
  - src/cli/commands/unshelve.spec.ts
  - src/cli/commands/archive.spec.ts
  - src/cli/commands/close.spec.ts
  - src/merge/verifiedMerge.spec.ts
  - src/cli/claudeCodeSession.spec.ts
specs:
  - 006-epics
  - 007-monorepo-support
  - 008-improve
  - 010-tagging
  - 011-deepen-spec-workspace
  - 013-deepen-verified-merge
adrs:
  - monorepo-projects
  - session-driver
keywords:
  - close
  - archive
  - shelve
  - unshelve
  - merge
  - tag
  - merge conflict
  - proposed ADR
---

# Spec lifecycle: archive, close, shelve

## Purpose

Ends a spec's life cleanly: merge and archive finished work, or set aside unfinished work without
losing it. Design: [SRD-26, SRD-30, SRD-32, SRD-35, SRD-36](../../v1/README.md).

## Capabilities

- A user can archive a finished spec; its folder moves to an archive with a note and its run history is kept.
- A user can close a spec: its branch is merged into the current branch and the spec is archived.
- On a terminal, closing a spec with unfinished tasks or unreviewed findings offers the missing run or review, again after each one, and closes once nothing is left.
- A user can undo a closed spec with one revert of its merge commit, found by the tag `spec/<spec>`; `tagOnClose: false` turns the tag off.
- A user can close all specs of an all-specs run with one merge.
- A user can shelve a spec with a reason: its branch is pushed (or kept local) and the spec archived unmerged.
- A user can unshelve a spec, which restores, merges and archives it as merged, or only restores it to continue.
- Shelved specs are listed separately in status and marked in stats and deviations.
- In project mode the merge check of close, shelve and unshelve covers the projects of the merged specs.
- After closing, unshelving with a merge or archiving, a user is offered an improve session once enough specs have merged; see [insights/improve](../insights/improve.md).
- Archives keep the improvements and the improve summary of the run; unshelve carries the reviewed ones back.

## Expectations

- Close and unshelve refuse a spec that still has proposed ADRs (unless forced, which warns); see [knowledge/adrs](../knowledge/adrs.md).
- A merge conflict only in the generated index is resolved by regenerating it, without a session.
- Close refuses unfinished tasks and unreviewed deviations or improvements (unless forced, which warns), a live run, or a dirty checkout or worktree before touching anything; without a terminal nothing is offered.
- A merging unshelve refuses unreviewed findings too; archive does not.
- A declined offer, or a run that leaves tasks open, ends the close with exit code 1 and the command to continue with.
- Every merge is a merge commit (`--no-ff`, never a fast-forward; per-task commits stay), followed by the configured check; a red check stops before archiving and tagging.
- After a successful merge (also when the branch was already merged) the local tag `spec/<spec>` is set on the commit where the branch entered the target's history, moving an existing one; the report prints `git revert -m 1 spec/<spec>` to undo the spec. Tags are never pushed; shelve and `unshelve --no-merge` set none.
- The wait for the machine-wide verify lock before a real merge can be interrupted (Ctrl-C): close and unshelve then end with `verify wait interrupted — nothing merged`, exit code 1, and the repo untouched.
- On a terminal, a merge conflict while closing or unshelving starts a Claude Code session that resolves and stages the conflicts but does not commit; specrun then checks no conflict markers are left, commits the merge (subject `Merge <ref> into <target>`, a body naming the resolved files, the commit trailers), runs the check and archives the spec. A session's own commit of exactly that merge is accepted; any other result, conflict markers left, or a conflict without a terminal undoes the merge.
- Nothing is pushed except by shelve.
- Archiving keeps run history so stats still cover the spec.
- Archiving removes the spec's local verify logs (`.specrun/logs/<spec>/`); shelve keeps them because the spec comes back.

## Pitfalls

- Without a resolver, a failed merge reports the conflicted files and is aborted; git's own output is not shown.
- A spec that ran in the shared all-specs worktree cannot be closed on its own.
