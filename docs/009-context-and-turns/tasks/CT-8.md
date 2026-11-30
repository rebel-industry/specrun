# CT-8 — Describe compactAt as the compaction window

Phase 3 · Needs: CT-3 · Implements: CTD-12

Features: setup/config

The README calls `compactAt` the "context size at which a session of that size compacts". The spike
measured otherwise: the agent SDK compacts 20–35k tokens _below_ `autoCompactWindow` (with 100 000:
at 64.6k–79.8k). With the XL default of 150 000 a session compacts at roughly 115–130k. Users who
tune the value must know that.

## Decisions

- **CTD-12** — `compactAt` is the compaction window passed as `autoCompactWindow`: the upper bound
  a turn's context stays under. The SDK compacts some 20–35k tokens before the context reaches it
  (`docs/spikes/compaction.md`, "Where compaction starts"). Behaviour and default stay unchanged.

## Read first

- `docs/spikes/compaction.md` — "Where compaction starts"
- `README.md` — the `sizes` row of the config table (around line 285)
- `src/config/configSchema.ts` — `SizeSchema`, `compactAt` comment if any (10–25)
- `docs/features/setup/config.md`, `docs/features/run/orchestration.md` — lines on compaction

## Changes

- `README.md` `sizes` row: `compactAt` is "the compaction window of a session of that size — the
  agent SDK compacts some 20–35k tokens before the context reaches it". Keep the rest of the row.
- A doc comment on `compactAt` in `configSchema.ts` saying the same in one line, if the field has a
  comment or the neighbouring fields have them.
- The feature docs only where they state a threshold.

## Done when

- No doc or comment in the repo describes `compactAt` as the point where compaction happens
  (`grep -rn compactAt README.md docs/features src`).
- `npm run check` and `npx tsx src/cli/main.ts check` are green.
