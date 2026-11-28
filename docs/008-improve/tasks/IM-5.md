# IM-5 — Offer improve after closing specs

Phase 1 · Needs: IM-4 · Implements: IMD-1, IMD-2, IMD-5 · Features: `specs/lifecycle`

After a command that merged and archived specs crosses a multiple of `improveEvery`, the user is asked to start an improve session.

## Decisions

- **IMD-1** (Counted specs) — A **merged spec** is an archived spec (`readArchivedHistories`) with `outcome.kind === 'merged'` and at least one entry in `samples`. Shelved specs and archives without samples don't count. Order: `archivedAt`, newest first. Counted per repository, also in project mode.
- **IMD-2** (When to offer) — After a command archived merged specs: `after` = merged specs now, `added` = how many of them this command archived. Offer when `floor((after - added) / n) < floor(after / n)`, n = `improveEvery` — once, also when several multiples were crossed. Nothing is stored; declining waits for the next multiple.
- **IMD-5** (Where to offer) — On an interactive terminal (`deps.interactive`) after `close`, `close --all`, the close question after a run, `unshelve` that merged, and `archive`. Without a terminal nothing is asked or printed. Also offered when the run just had `--improve` (wider scope). Yes starts IMD-3 with the default `--last`; no prints `Later: specrun improve`. A `SpecrunError` of the improve session after a close is a `warning: …` on stderr; the exit code of the command does not change, and Claude's exit code is ignored there.

Agreed UI/UX of this part:

```
10 specs merged.
Run specrun improve focused on the last 10? [Y/n]
```

## Read first

- `src/cli/commands/close.ts` — `runClose` (also called after a run), `CloseOverrides` (`launch`, `run`)
- `src/cli/commands/archive.ts` — `register` has no overrides yet
- `src/cli/commands/unshelve.ts` — `result.closed` is null without a merge
- `src/cli/prompter.ts` — `askYes`
- `src/cli/commands/close.spec.ts`, `archive.spec.ts` — harness; `test/fixtures/archive.ts` to prepare nine archives
- `src/improve/` (IM-3), `src/cli/commands/improve.ts` (IM-4)

## Changes

- `src/cli/offerImprove.ts`: `offerImprove({ repoRoot, config, archived: string[] }, deps, overrides)`. `added` = the merged specs among `archived` (read after archiving). Returns without output when not interactive, `improveEvery` is null or nothing is due. Only a `SpecrunError` becomes a warning.
- Call it after the report is printed in `runClose` (one spec or all), `unshelve` (only when it merged) and `archive`. Pass the command's launch override on; `archive`'s `register` gets an overrides argument with `launch`.

## Done when

- `src/cli/offerImprove.spec.ts`: due / not due; one question when several multiples are crossed; no and Ctrl+C print `Later: specrun improve`; not interactive prints nothing; `null`; a claude that can't start only warns.
- `close.spec.ts`: the tenth close asks after the report and starts Claude in the repo root; `close --all` from 9 to 11 asks once. `archive.spec.ts` the tenth archive asks. Unshelve: at least that `--no-merge` doesn't offer.
- Existing close / archive / unshelve cases unchanged.
