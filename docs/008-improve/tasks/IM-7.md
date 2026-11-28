# IM-7 — Improvements in archives and stats

Phase 2 · Needs: IM-1 · Implements: IMD-15, IMD-18, IMD-19, IMD-20 · Features: `insights/stats`, `specs/lifecycle`

Improvements and the cost of improve sessions survive archiving, come back with `unshelve`, and show up in `specrun stats`.

## Decisions

- **IMD-15** (Improvement) — Finding shape (zod): `title`, `files: string[]` (≥ 1), `features: string[]`, `problem`, `solution`, `benefit`, `sketch: { before, after }` (ASCII), `strength: 'strong' | 'worth-exploring' | 'speculative'`, `size` (`SIZE_NAMES`), `deviations: string[]` (deviation ids). The tool input adds `spec` (one of the run's specs; unknown → the last). No HTML report, no cap on the number; strongest first. Id: first 12 hex of sha256 over `[title, files, problem]`.
- **IMD-18** (Run log) — Event `improve.finished` per spec of the run, without `task`: `outcome: 'reported' | 'failed' | 'stopped'`, `error?`, `sessionId`, `model`, `account?`, `improvements` (those of this spec), `stats` (turns, peakContext, tokens, costUsd, durationMs) or `null`. The **owner** is the last spec; only its event carries `stats` (over all segments), so cost counts once. Findings of a `reported` event replace the spec's earlier ones; `failed` / `stopped` don't. The log is committed after the events (`chore(specrun): <spec> run log`). Event `improvements.reviewed { improvements: string[] }` marks ids as reviewed.
- **IMD-19** (Archive) — `history.json` gets `improvements` (entries with `spec`, `id`, `reviewed` and the finding; default `[]`) and `improve` (the summary of IMD-20 or `null`; default `null`). Both additive, `version` stays 1. `unshelve` carries reviewed improvement ids back like reviewed deviations.
- **IMD-20** (Stats) — `specrun stats` shows an IMPROVE table (spec, sessions, turns, in, out, cache read, peak context, cost) when any spec has an `improve.finished` with stats, and `--json` `improve` (additive). Improve sessions are no task samples: groups, calibration and the account table stay as they are.

## Read first

- `src/archive/history.ts` — `HistorySchema`, how `planning` and `verify` are defaulted
- `src/archive/archiveSpec.ts` — `ArchiveSource`, `readArchiveSource`, `writeArchive` (`keepHistory`)
- `src/archive/unshelveSpec.ts` lines 284–303, 324 — carrying `deviations.reviewed` back; `carriedReviewed`; `src/cli/commands/unshelve.ts` line 54
- `src/stats/aggregate.ts` — `planningSummary` as pattern; `src/stats/jsonOutput.ts` — `PlanningSummarySchema`, `StatsJsonSchema`
- `src/cli/commands/stats.ts` — `planningTable` and where `planning` is gathered and printed (also the no-samples branch)
- `docs/json-output.md` — the stats section
- `src/improve/improvements.ts` (IM-1)

## Changes

- `jsonOutput.ts`: improve summary schema (sessions, turns, inputTokens, outputTokens, cacheRead, cacheWrite, peakContext, costUsd) and `improve` in `StatsJsonSchema`. `aggregate.ts`: `improveSummary(events)` over `improve.finished` with stats, null when none.
- `history.ts`, `archiveSpec.ts`: the two fields; improvements or a summary alone keep `history.json`.
- `unshelveSpec.ts`: one commit appends `deviations.reviewed` and / or `improvements.reviewed`; `carriedReviewed` counts both and the report line reads `<n> reviewed finding(s) recorded in the branch log`. Update the assertion of that line if a test has one (expected change).
- `stats.ts`: the table and the JSON field. `docs/json-output.md`: the field.

## Done when

- Specs next to each module: old `history.json` without the fields parses; archive keeps reviewed and open improvements; failed sessions with stats count in the summary.
- `unshelveSpec.spec.ts`: reviewed improvements come back in the log, also without reviewed deviations.
- `stats.spec.ts`: table only with data, JSON field, groups and calibration unchanged by an improve event.
- Exact-shape assertions on `History` or `StatsJson` gain the new fields (expected changes).
