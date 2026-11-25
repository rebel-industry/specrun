# IX-4 — `specrun check` umbrella with the index check

Phase 1 · Needs: IX-3 · Implements: IXD-9, IXD-8 (index rules), IXD-11 (check part)

One command validates the feature map, the ADRs and the index. `specrun features check` becomes
an alias with the same behaviour, so existing verify steps keep working.

## Decisions

- **IXD-9** —
  - `specrun check` runs the feature map check, the ADR check and the index check, printing
    problems as `features check` does today: `warning: ` prefix, `path: message`.
  - It ends with `N errors, M warnings`, or `OK — <n> features, <m> ADRs, index up to date`.
  - It exits 1 on errors.
  - `specrun features check` stays as an alias with the same behaviour.
  - Without a feature map and without `adrDir` it prints
    `No feature map or ADRs (<featuresDir>/ and <adrDir>/ do not exist)` and passes.
- **IXD-8** (index part) —
  - a stale index → error `index is stale — run specrun index`, on the `indexFile` path;
  - a missing index file → warning `index file is missing — run specrun index`.
- **IXD-11** — Stale = the file content ≠ the freshly generated text.
- With only ADRs (no feature map) the feature map check is skipped. With only a map the ADR
  check runs on an empty set: adrIds is empty, and ADR `specs:` checks are skipped.

## Read first

- `src/cli/commands/features.ts` — the current gathering (active specs' task features, known
  specs from `archiveRoot`) and output to move
- `src/cli/commands/features.spec.ts` — its tests; they must keep passing through the alias
- `src/features/checkFeatureMap.ts` — `checkFeatureMap` with `adrIds` (IX-2)
- `src/adr/checkAdrs.ts` (IX-2), `src/adr/loadAdrs.ts` (IX-1)
- `src/index/syncIndex.ts` (IX-3) — `generateIndex`
- `src/cli/program.ts` — registration

## Changes

- New `src/check/repoCheck.ts`:
  - `runRepoCheck(repoRoot, config): RepoCheckResult | null`, pure apart from file reads;
  - `null` when there is no feature map and no `adrDir`;
  - it gathers what `features.ts` gathers today, runs both checks plus the index check, and
    returns `{ problems, features, adrs }`.
  - Move the gathering out of `features.ts`, don't copy it.
- New `src/cli/commands/check.ts`:
  - registers `specrun check` ("Validate the feature map, ADRs and index");
  - exports the action, which `features.ts` reuses for `features check`;
  - only `src/cli/` sets `process.exitCode`.
- Update the description of `features check` to say it is an alias of `specrun check`.
- Tests:
  - `src/check/repoCheck.spec.ts`: map only, ADRs only, both, neither; stale index error,
    missing index warning, fresh index OK;
  - `src/cli/commands/check.spec.ts`: the OK line, the error count line, exit code, the
    nothing-there line.

## Done when

- `npx tsx src/cli/main.ts check` and `npx tsx src/cli/main.ts features check` give the same
  output in this repo and exit 0. This repo has no `adrDir` or index yet (IX-10 adds them), so
  expect only warnings: missing keywords and a missing index.
- The `features.spec.ts` cases pass. Their expected texts change only where the output now
  differs: the OK line and the nothing-there line (expected changes, named in your deviations).
