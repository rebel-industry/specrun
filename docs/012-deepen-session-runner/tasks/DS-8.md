# DS-8 — Stats read improve and merge sessions from their events

Phase 3 · Needs: DS-5, DS-6 · Implements: DSD-15, DSD-18 (json-output)

Improve sessions now log `session.*` events with improve scope, and merge sessions log them with
merge scope to every spec of `run --all`. Make stats read both from those events: the improve
summary keeps its shape and legacy numbers, and a new merge line counts each merge session once.

## Decisions

- **DSD-15** — `improveSummary` counts improve-scope `session.finished` events (sessions =
  distinct session ids, an anonymous segment counts as one; sums; max `peakContext`) plus each
  legacy `improve.finished` with `stats` whose `sessionId` has no improve-scope
  `session.finished` in the log — same shape and numbers for old logs. New `mergeSummary(logs:
readonly (readonly SpecrunEvent[])[]): MergeSummary | null` over the live (not archived) specs'
  logs: merge-scope `session.finished` deduped by `runId` + `sessionId` + `segment`, sessions =
  distinct `runId` + `sessionId`; `MergeSummarySchema` = the fields of `ImproveSummarySchema`.
  Stats JSON gains `merge: MergeSummary | null` (additive, `version` stays 1); the table prints
  `Merge sessions (run --all): <n> · <turns> turns · <cost>` when not null. Archived specs and
  `history.json` contribute nothing to it. Improve and merge sessions are no task samples.
- **DSD-18 (part)** — `docs/json-output.md` describes `merge` and the new source of `improve`.
- Q2: live run logs only, deduped by session; archived specs add nothing.
- Side effects: `archiveSpec` stores `improveSummary(events)` in `history.json` — it gets the new
  numbers through the same function, shape unchanged. `accountSummary` and
  `verifySummary.sessionMs` already skip non-task scopes (DS-1). A merge segment appears in
  several logs with the same `runId`, `sessionId` and `segment` (DS-6 appends with one `runId`).

## Read first

- `src/stats/aggregate.ts` — `improveSummary`, `accountSummary` (pattern)
- `src/stats/jsonOutput.ts` — `ImproveSummarySchema`, `StatsJsonSchema`
- `src/cli/commands/stats.ts` — `improveTable`, where `improve` is built (live + archived) and
  printed, for table and `--json`
- `src/stats/aggregate.spec.ts`, `src/cli/commands/stats.spec.ts` — cases to extend
- `src/archive/archiveSpec.ts` — the `improve: improveSummary(events)` line (guard)
- `docs/json-output.md` — the `improve` paragraph and the JSON example

## Changes

- `aggregate.ts`: `improveSummary` per DSD-15; new `mergeSummary`.
- `jsonOutput.ts`: `MergeSummarySchema` / `MergeSummary`; `StatsJsonSchema.merge`.
- `stats.ts`: compute `merge` from the live specs' events; print the line after the improve
  table; add it to `--json`. Exact-shape assertions on the stats JSON gain `merge` — an expected
  change.
- `docs/json-output.md`: `merge` (what counts, dedupe, live only, no task samples) and the
  `improve` source (session events; legacy `improve.finished.stats`); the example gets
  `"merge": null`.

## Done when

- `aggregate.spec.ts`: `improveSummary` over a legacy log (only `improve.finished` with stats)
  gives today's numbers; over a new log (improve-scope session events, `improve.finished` with
  `stats: null`) the same totals; a mixed log counts each session once. `mergeSummary` over two
  logs holding the same merge session counts it once; null without merge sessions.
- `stats.spec.ts`: the merge line in the table and `merge` in `--json`; nothing printed without
  merge sessions.
- `npm run check` is green.
