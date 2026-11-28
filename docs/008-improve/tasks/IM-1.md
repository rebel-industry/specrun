# IM-1 — Config keys, improve events and improvement entries

Phase 1 · Needs: — · Implements: IMD-7, IMD-15, IMD-18 · Features: `setup/config`, `insights/run-log`

The data model everything else builds on: two config keys, two run log events and a pure module that derives a spec's improvements from its log. Nothing writes the events yet.

## Decisions

- **IMD-7** (Config) — `improveEvery`: positive integer or `null` (never offer), default `10`. `improveAfterRun`: boolean, default `false`.
- **IMD-15** (Improvement) — Finding shape (zod): `title`, `files: string[]` (≥ 1), `features: string[]`, `problem`, `solution`, `benefit`, `sketch: { before, after }` (ASCII), `strength: 'strong' | 'worth-exploring' | 'speculative'`, `size` (`SIZE_NAMES`), `deviations: string[]` (deviation ids). The tool input adds `spec` (one of the run's specs; unknown → the last). No HTML report, no cap on the number; strongest first. Id: first 12 hex of sha256 over `[title, files, problem]`.
- **IMD-18** (Run log) — Event `improve.finished` per spec of the run, without `task`: `outcome: 'reported' | 'failed' | 'stopped'`, `error?`, `sessionId`, `model`, `account?`, `improvements` (those of this spec), `stats` (turns, peakContext, tokens, costUsd, durationMs) or `null`. The **owner** is the last spec; only its event carries `stats` (over all segments), so cost counts once. Findings of a `reported` event replace the spec's earlier ones; `failed` / `stopped` don't. The log is committed after the events (`chore(specrun): <spec> run log`). Event `improvements.reviewed { improvements: string[] }` marks ids as reviewed.

## Read first

- `src/config/configSchema.ts` — `ConfigSchema`, `chimeOnFinish` as the pattern for a key with its comment; `SIZE_NAMES`
- `src/config/configSchema.spec.ts` — how defaults and invalid values are asserted
- `src/events/eventSchema.ts` — `DeviationsReviewedSchema`, `PlanSessionSchema` (events without `task`), `SessionFinishedSchema` (numeric fields), `EventSchema` union
- `src/stats/aggregate.ts` lines 91–149 — `deviationId`, `deviationEntries`: pattern for ids and the reviewed flag; `SpecInput`
- `src/events/taskState.ts` line 133 — the reducer's `default` branch: events without `task` don't change task state
- `test/fixtures/specRepo.ts` — `eventLine`

## Changes

- `configSchema.ts`: `improveEvery`, `improveAfterRun`.
- `eventSchema.ts`: `ImprovementSchema` (finding without `spec`/`id`; type `Improvement`), `improve.finished`, `improvements.reviewed`; both in the `EventSchema` union. `improvements.reviewed` takes at least one id.
- `src/improve/improvements.ts`: `improvementId(finding)`, zod `ImprovementEntrySchema` (finding + `spec`, `id`, `reviewed` defaulted to `false`) and `improvementEntries(specs: readonly SpecInput[]): ImprovementEntry[]` — findings of each spec's latest `reported` event, in their order, `reviewed` from every `improvements.reviewed` of that spec's log.
- `ImprovementEntrySchema` must be importable by `src/stats/jsonOutput.ts` and `src/archive/history.ts` without an import cycle.

## Done when

- `configSchema.spec.ts`: defaults; `improveEvery: null` valid; `0`, `-1`, `1.5` rejected.
- `src/improve/improvements.spec.ts`: no event → `[]`; a later `reported` replaces; a later `failed` or `stopped` doesn't; reviewed ids are marked and an identical finding reported again stays reviewed; the id depends on title, files and problem only.
- Events round-trip through `EventSchema`; task state of a log with both events is unchanged (`src/events/taskState.spec.ts`).
