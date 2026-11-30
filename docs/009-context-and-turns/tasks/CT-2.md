# CT-2 — Spike: auto-compaction in Agent SDK sessions

Phase 1 · Needs: — · Implements: CTD-4

CT-3 relies on SDK behaviour that nobody has tried in this project. Prove it with real sessions and
write down the result. The spike spends real plan usage (well under $1): run it once or twice, with
`haiku` only.

## Decisions

- **CTD-4** — `spikes/compaction-spike.ts` runs real sessions with `haiku` and
  `autoCompactWindow: 100000` and proves P1–P4: P1 the session compacts by itself; P2
  `additionalContext` of a `SessionStart` hook with source `compact` reaches the model; P3 a
  `resume` of the compacted session keeps the small context and compacts again with the option; P4
  costs stay cumulative over both. Any failure blocks the task and so CT-3.

## Read first

- `spikes/sdk-spike.ts` — pattern: temp workdir, `run()`, messages to `spikes/out/` (ignored by git)
- `docs/spikes/agent-sdk.md` — pattern for the result document
- `src/session/sdkSession.ts` — `options` (171–183): the spike uses the same shape, with
  `tools: ['Read', 'Bash']` and no MCP server
- `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` — only with `grep -n`:
  `autoCompactWindow`, `SDKCompactBoundaryMessage`, `SessionStartHookInput`,
  `SessionStartHookSpecificOutput`, `HookCallbackMatcher`

## Changes

- `spikes/compaction-spike.ts`: writes filler text files into the temp workdir; the first prompt
  asks to read them one by one with `Read`, in separate turns, until more than 100k tokens are in
  context. Options: `settings: { autoCompactWindow: 100_000 }` and a `SessionStart` hook that, for
  source `compact`, returns a code word that appears nowhere else. The last step asks for the code
  word.
  Then a `resume` with the same options and more files. Prints per run: context per turn,
  `compact_boundary` messages (`trigger`, `pre_tokens`, `post_tokens`), hook calls, the answer,
  `total_cost_usd` and `modelUsage`.
- `package.json`: script `spike:compaction` next to `spike`.
- `docs/spikes/compaction.md`: date, SDK and Claude Code version, a P1–P4 table with the measured
  numbers, how far above the window compaction starts, what `compact_boundary` contains, what CT-3
  must know (exact option and hook shape that worked).

## Done when

- The spike ran to the end and `docs/spikes/compaction.md` states passed for each of P1–P4, with
  numbers from that run.
- If one of P1–P4 fails, or no real session can be started from here: write what was measured into
  the document and call `block_task` (kind `impossible`) naming the failed point. Don't design an
  alternative.
- No test calls the SDK; `npm run check` is green.
