# IM-3 — Merged specs, git range and the status countdown

Phase 1 · Needs: IM-1 · Implements: IMD-1, IMD-2, IMD-4, IMD-8 · Features: `specs/format`, `specs/lifecycle`

Pure logic for counting merged specs, deciding when to offer, choosing the last n and building the message, plus the one git query it needs. `specrun status` shows the countdown as the first user.

## Decisions

- **IMD-1** (Counted specs) — A **merged spec** is an archived spec (`readArchivedHistories`) with `outcome.kind === 'merged'` and at least one entry in `samples`. Shelved specs and archives without samples don't count. Order: `archivedAt`, newest first. Counted per repository, also in project mode.
- **IMD-2** (When to offer) — After a command archived merged specs: `after` = merged specs now, `added` = how many of them this command archived. Offer when `floor((after - added) / n) < floor(after / n)`, n = `improveEvery` — once, also when several multiples were crossed. Nothing is stored; declining waits for the next multiple.
- **IMD-4** (Message and git range) — The message is `/specrun:improve-codebase-architecture` alone without merged specs. Otherwise it continues with a focus hint, the specs newest first (`- <name> — <title>`, plus ` [<projects>]` when the history has projects), and `Their changes: git log --oneline --stat <sha7>..HEAD`. `<sha>` is the oldest commit that added `<specsDir>/<spec>/tasks.yaml` of any of the listed specs (the planning commit); not `history.commit`, because specs closed together by `close --all` would lose their work. No such commit or a git failure → the line is left out. Exact text in the UI/UX section.
- **IMD-8** (Status) — The overview of `specrun status` (no spec named) ends with `Next improve offer: after <k> more specs` (`1 more spec`), k = n − (merged specs mod n). Also after `No specs found …`. Left out with `--json`, `--project`, `improveEvery: null` or no merged spec.

Agreed UI/UX of this part:

```
/specrun:improve-codebase-architecture Focus hint — a starting point, not a limit:
look first at the code the last 10 merged specs changed, and follow the friction
wherever it leads.

Specs, newest first:
- 010-team-calendar — Team calendar
- 009-invoice-export — Invoice export
Their changes: git log --oneline --stat 1a2b3c4..HEAD
```

```
Next improve offer: after 3 more specs
```

## Read first

- `src/archive/history.ts` — `History`, `readArchivedHistories`, `isShelved`
- `src/plan/planContext.ts` + spec — pattern for a pure message builder
- `src/git/git.ts` — `Git` interface, `countCommits`, `listFiles`; `src/git/git.spec.ts` for the real-repo harness
- `src/cli/commands/status.ts` — the overview branch, incl. the `No specs found` return; `status.spec.ts`
- `test/fixtures/archive.ts` — `writeArchivedHistory` (fixed `archivedAt`, one sample)

## Changes

- `src/improve/mergedSpecs.ts`: `mergedSpecs(histories)` (newest first), `offerDue({ after, added, every })`, `specsUntilOffer(count, every)`, `lastMerged(histories, n)`.
- `src/improve/improveMessage.ts`: the message from the chosen histories and the range start (`string | null`).
- `git.ts`: `oldestCommitAdding(paths): Promise<string | null>` — the last line of `git log --diff-filter=A --format=%H -- <paths>`; no match, empty `paths` or a failure → `null`. It must find paths deleted since.
- `writeArchivedHistory`: optional `archivedAt`; existing calls unchanged.
- `status.ts`: the line, after a blank line below the tables, or below `No specs found under …`.

## Done when

- `mergedSpecs.spec.ts`: shelved and sample-less archives don't count; order; `offerDue` for 9→10, 9→12, 10→11, 19→21, 8→30 (once) and `added` 0; countdown at 0, 7 and 10 of 10 (10, 3, 10).
- `improveMessage.spec.ts`: no specs; with and without range; projects shown. Text exactly as in the sketch (one line break per line shown).
- `git.spec.ts`: oldest of several additions, of a path deleted later, `null` for an unknown path.
- `status.spec.ts`: shown below tables and below `No specs found`; hidden with `--json`, `--project`, `null` and no merged spec; `1 more spec`. Other cases unchanged.
