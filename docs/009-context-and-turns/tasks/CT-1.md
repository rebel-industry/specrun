# CT-1 — Count turns per segment

Phase 1 · Needs: — · Implements: CTD-1, CTD-2, CTD-3

Resumed segments record 0 or too few turns, because `result.num_turns` is treated as cumulative. It
counts only the current `query()`; costs and tokens are cumulative and stay as they are.

## Decisions

- **CTD-1** — `turns` leaves `CumulativeTotals` and stays in `SegmentStats`. A segment's turns = the
  number of unique main-agent API message ids it saw, with or without a `result`;
  `result.num_turns` is not read. Subagent messages (`parent_tool_use_id` set) don't count.
- **CTD-2** — Messages with model `<synthetic>` are no turns: not in `stats.turns`, `onTurn` or
  `analyzeSession`. Their `error: 'rate_limit'` still marks a limit hit. `ANALYZER_VERSION`
  becomes 3.
- **CTD-3** — Recorded events and archived histories are not rewritten. `docs/json-output.md` says
  that turns recorded before this change miss most turns of resumed segments.

## Read first

- `src/session/agentSession.ts` — `CumulativeTotals`, `SegmentStats` (lines 5–19)
- `src/session/sdkSession.ts` — `ZERO_TOTALS` … `deltaTotals` (49–91), `handle` (211–245), the
  totals at the end of `run` (264–286)
- `src/session/sdkSession.spec.ts` — `runScript`, totals tests (285–415), observer test (433–480)
- `src/runner/runSpec.ts` — `cumulativeOf` (218–234)
- `src/analytics/analyzeSession.ts` — message loop (148–185); `src/analytics/metricsSchema.ts` (4)
- `src/analytics/analyzeSession.spec.ts` — pattern for the new analyzer case
- `test/fakes/fakeSession.ts` — `add` (75–94); `test/fixtures/sdkMessages.ts` — `assistantMessage`
- `docs/json-output.md` — stats section (16–90); `docs/spikes/agent-sdk.md` — Consequences

## Changes

- `agentSession.ts`: remove `turns` from `CumulativeTotals`;
  `SegmentStats = CumulativeTotals & { turns, peakContext, durationMs }`.
- `sdkSession.ts`: drop `turns` from the totals helpers; `stats.turns = state.turns.size` in both
  branches. In `handle`, skip synthetic messages after the `rate_limit` check, where subagent
  messages are skipped.
- `runSpec.ts` `cumulativeOf` and `fakeSession.ts` `add`: no `turns`.
- `analyzeSession.ts`: skip assistant messages with model `<synthetic>`; `ANALYZER_VERSION` 3.
  Share one `SYNTHETIC_MODEL` constant between session and analytics.
- `assistantMessage` fixture: optional `model` (default unchanged).
- `docs/json-output.md`: the note of CTD-3. `docs/spikes/agent-sdk.md`: one line — `num_turns` is
  per `query()`, unlike the costs.

## Done when

- `sdkSession.spec.ts` covers, with cumulative costs: a resumed segment with fewer and one with more
  turns than the one before; three segments in a row, each reporting its own turns; a `num_turns`
  that differs from the seen messages is ignored; a synthetic `rate_limit` message gives outcome
  `limit`, no turn and no `onTurn`; a subagent message is no turn.
- `analyzeSession.spec.ts`: a synthetic message adds no turn.
- Expected changes: in `sdkSession.spec.ts` the totals tests ("computes per-segment deltas …", "a
  first segment …", "without a result …" — no `turns` in `previous` / `cumulative`, turns from
  messages); `previous?.turns` in `runSpec.spec.ts` (lines 358 and 689) becomes
  `previous?.costUsd` with the fake's value.
- Costs, tokens and `peakContext` in all other tests are unchanged.
