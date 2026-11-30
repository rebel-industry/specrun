# CT-3 — Compact the context of XL tasks

Phase 2 · Needs: CT-1, CT-2 · Implements: CTD-5, CTD-6

Sessions of XL tasks compact their context at a configured size, and the agent gets its task prompt
back after every compaction. The option and hook shape that works is in the notes of CT-2 and
`docs/spikes/compaction.md`; where they differ from this brief, they win.

## Decisions

- **CTD-5** — _default_ — optional `sizes.<size>.compactAt` (integer, 100 000 – 1 000 000): the
  context size at which a session of that size compacts. `DEFAULT_SIZES.XL.compactAt` = 150 000; the
  other sizes have none. Without it specrun passes no compaction setting. Improve and merge sessions
  never compact.
- **CTD-6** — _default_ — after each compaction the full original task prompt (protocol, spec rules,
  brief, dependency notes) is put back through the `SessionStart` hook, preceded by: "The
  conversation was compacted. Your task prompt, unchanged, follows; work already done is in the
  worktree (`git status`, `git diff`)." It applies to resumed segments too.
- Side effects: `calibrate` returns `config.sizes[size]` as `current` in `--json` output, so it must
  pick `turns` and `usd`. `sizes.XL` is replaced as a whole by a project's override, which then has
  no `compactAt`.

## Read first

- `docs/spikes/compaction.md` — what works
- `src/config/configSchema.ts` — `SizeSchema`, `DEFAULT_SIZES` (8–22);
  `src/config/configSchema.spec.ts` — `SizeSchema` tests (194–206)
- `src/session/agentSession.ts` — `SegmentInput`
- `src/session/sdkSession.ts` — `options` (around 171); `src/session/sdkSession.spec.ts` — options
  tests (from line 70)
- `src/runner/runSpec.ts` — the session loop: `buildPrompt` call and `deps.session.run` (625–712)
- `src/runner/improveRun.ts` — `deps.session.run` (around 521); `src/runner/resolveMerge.ts` (44–60)
- `src/stats/aggregate.ts` — `CalibrationRow`, `calibrate` (303–345)
- `README.md` — config table row `sizes` (282)

## Changes

- `configSchema.ts`: `compactAt` in `SizeSchema` and in `DEFAULT_SIZES.XL`.
- `agentSession.ts`: `SegmentInput.compaction: { window: number; taskPrompt: string } | null`.
- `sdkSession.ts`: with `compaction`, add the `settings` and the hook of CT-2's result and the text
  of CTD-6; with null the options are exactly today's. Put building them into its own module
  `src/session/compaction.ts`.
- `runSpec.ts`: when the task's size has `compactAt`, build the task prompt for every segment (also
  a resumed one) and pass it as `taskPrompt`; `session.started` keeps recording `NO_PARTS` for
  resumed segments. Otherwise pass null.
- `improveRun.ts`, `resolveMerge.ts` and the `segmentInput` helper of the session spec: null.
- `aggregate.ts`: `current` holds only `turns` and `usd`.
- `README.md`: `compactAt` in the `sizes` row, its range, and that overriding `sizes.XL` drops the
  default.

## Done when

- `configSchema.spec.ts`: XL default 150 000, none elsewhere, below 100 000 and above 1 000 000
  rejected, an override of XL without the key has none.
- `compaction.spec.ts`: the hook returns the intro line and the task prompt for source `compact`
  and nothing for other sources.
- `sdkSession.spec.ts`: options with `compaction`, on a new and on a resumed session; without it
  no `settings` and no `hooks` key.
- `runSpec.spec.ts`: an XL task passes window and full prompt in the first and in a resumed segment
  (the resumed one still prompts with its follow-up text); an S task passes null.
- `aggregate.spec.ts`: an XL row's `current` has no `compactAt`.
- Expected changes: objects that list every `SegmentInput` field.
