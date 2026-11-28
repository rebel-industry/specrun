# IM-4 — The specrun improve command

Phase 1 · Needs: IM-2, IM-3 · Implements: IMD-3, IMD-4, IMD-6 · Features: `specs/lifecycle`, `run/accounts`

The user can start an interactive improve session on the last merged specs at any time. The same function is called by the offer of the next task.

## Decisions

- **IMD-3** (`specrun improve`) — `specrun improve [--last <n>] [--print] [--account <name>]` starts Claude Code in the repo root with one argument, the message of IMD-4 (no context file). Account through `accountForSession`. `--print` prints the message and needs no terminal or account; otherwise without a terminal: `SpecrunError('terminal-required', 'specrun improve needs a terminal', …)`. `--last` is a positive integer, default `improveEvery`, or 10 when that is `null`. Before the start it prints `Improving the architecture with Claude — focus: last <n> merged specs` (the number of specs found; without the focus part when there are none). A claude that can't start: `SpecrunError('claude-missing', …)` as in `runReview`. The command exits with Claude's code.
- **IMD-4** (Message and git range) — The message is `/specrun:improve-codebase-architecture` alone without merged specs. Otherwise it continues with a focus hint, the specs newest first (`- <name> — <title>`, plus ` [<projects>]` when the history has projects), and `Their changes: git log --oneline --stat <sha7>..HEAD`. `<sha>` is the oldest commit that added `<specsDir>/<spec>/tasks.yaml` of any of the listed specs (the planning commit); not `history.commit`, because specs closed together by `close --all` would lose their work. No such commit or a git failure → the line is left out. Exact text in the UI/UX section.
- **IMD-6** (Changes of an improve session) — After an interactive improve session (command or offer): when the main checkout was clean before and is not now, ask `Commit the improve changes? [Y/n]`; yes commits everything there as `docs: improve session` + `commitTrailers` and prints `✔ Committed docs: improve session (commit <sha7>)`; no prints `Uncommitted changes left — specrun close refuses until they are committed or stashed.`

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

## Read first

- `src/cli/commands/review.ts` + `review.spec.ts` — pattern: overrides, `accountForSession`, `--print`, terminal check, `claude-missing`, exit code; the spec's account harness
- `src/cli/afterRun.ts` — the `dirty` check and the commit (`addAll`, `commit`, trailers)
- `src/cli/prompter.ts` — `askYes`
- `src/cli/program.ts` — registration
- `src/archive/history.ts` — `readArchivedHistories`

## Changes

- `src/cli/commands/improve.ts`: `runImprove(flags, repoRoot, config, deps, overrides): Promise<number | null>` (null after `--print`) and `register`. Message and selection come from IM-3's modules; range paths are `<specsDir>/<spec>/tasks.yaml`.
- The commit question (IMD-6) is part of `runImprove`; a non-zero exit of Claude still asks (the session may have written files).
- `--last`: rejects anything but a positive integer with `SpecrunError('spec-invalid', …)`.
- `program.ts`: register after `review`.

## Done when

- `improve.spec.ts` (fake `launch`, temp git repo): args, cwd and message; default `--last` from `improveEvery`, 10 for `null`; fewer specs than `--last`; no merged specs; `--print` without terminal and without resolving a token; terminal error; missing claude; `--account`; exit code passed on.
- Commit question: asked only clean → dirty; yes commits with trailers, no prints the hint; not asked when the checkout was dirty before.
- `program.spec.ts` lists the command, if it enumerates commands (expected change).
