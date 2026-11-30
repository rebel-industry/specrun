# Spike: auto-compaction in Agent SDK sessions

2026-11-30 · `@anthropic-ai/claude-agent-sdk` 0.3.319, Claude Code 2.1.319 (`claudeCodeVersion`
of the SDK package) · model `haiku` (`claude-haiku-5-5`) · script
[`spikes/compaction-spike.ts`](../../spikes/compaction-spike.ts) (`npm run spike:compaction`, raw
messages and `compaction-summary.json` in `spikes/out/`).

Question (CTD-4): can a task session compact itself at a configured window, get a reminder back
through a hook after each compaction, be resumed compacted, and keep cumulative costs? **Yes —
P1–P4 passed.**

Setup: 8 filler files (~380 lines each, ~20k tokens) per query, read one per turn with `Read`;
run 1 reads `part-a-*`, run 2 resumes the session and reads `part-b-*`. The `SessionStart` hook
returns a random code word (`HERON-9930AE60`) for source `compact`; it appears nowhere else.
Total spend of the run: $0.155.

| Point                                              | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1 compacts by itself                              | ✅ passed. Run 1: 4 `compact_boundary` messages, all `trigger: "auto"`; `pre_tokens` 79 837 / 65 875 / 73 869 / 74 091 → `post_tokens` 14 556 / 6 657 / 7 068 / 7 125. Context per turn (input + cache read + cache write) peaked at 69 688 and never reached the window: 3 476, 29 327, 37 398, 59 666, 67 344, ⟂ 30 977, 39 160, 61 446, ⟂ 16 754, … The model's own window is 1M (`modelUsage.contextWindow`), so compaction came from the option alone. |
| P2 `additionalContext` of `SessionStart`/`compact` | ✅ passed. The hook ran once per compaction (8 calls, all `source: "compact"`, none with `startup`/`resume`). Both answers were `CODE WORD: HERON-9930AE60`. Each later compaction summary carries the word forward ("Session code word from the SessionStart hook: …"), so it stays known between compactions as well.                                                                                                                                     |
| P3 resume keeps the small context, compacts again  | ✅ passed. Same `session_id` (`4d2f7962-…`). The first turn of the resume had 18 306 tokens of context (last compaction left 7 125, plus the new prompt) instead of ~70k. With the same options it compacted 4 more times: `pre_tokens` 64 654 / 66 328 / 74 711 / 74 844 → `post_tokens` 14 941 / 7 311 / 7 482 / 7 283, again only `auto`, and the hook ran each time.                                                                                    |
| P4 costs cumulative                                | ✅ passed. `total_cost_usd` 0.07714 after run 1, 0.15478 after the resume (segment = 0.07764). `modelUsage` is cumulative too: input 83 220 → 165 058, cache read 610 858 → 1 222 874, cache write 276 411 → 552 848, output 14 945 → 31 161. Compaction calls are included in these totals. `num_turns` is per query (21 and 21), as known from the SDK spike.                                                                                             |

## Where compaction starts

Not above the window — below it. With `autoCompactWindow: 100000` compaction ran at `pre_tokens`
64.6k–79.8k, i.e. 20–35k under the window (Claude Code keeps a buffer for the summary and the
next response). The largest context any turn sent was 70 491. CT-3 should treat the window as the
upper bound a turn's context stays under, not as the point where compaction happens. Each
compaction took 10–15.5 s (`duration_ms` 10 187–15 471) and left 6.7k–15k tokens.

## What `compact_boundary` contains

```json
{
  "type": "system",
  "subtype": "compact_boundary",
  "compact_metadata": {
    "trigger": "auto",
    "pre_tokens": 79837,
    "post_tokens": 14556,
    "cumulative_dropped_tokens": 65281,
    "duration_ms": 10187,
    "preserved_segment": { "head_uuid": "…", "anchor_uuid": "…", "tail_uuid": "…" },
    "preserved_messages": { "anchor_uuid": "…", "uuids": ["…"], "all_uuids": ["…"] }
  },
  "session_id": "…",
  "uuid": "…"
}
```

Around it the SDK sends `system:status` messages: `status: "compacting"` before and
`status: null, compact_result: "success"` after (2 per compaction). `post_tokens` is optional in
the type but was set every time.

## What CT-3 must know

- **Option:** `settings: { autoCompactWindow: 100_000 }` in `Options` (the `Settings` object, not a
  path). Allowed range 100 000–1 000 000 per the settings type. Pass it again on every `resume`;
  the resume above did and compacted again.
- **Hook shape that worked:**

  ```ts
  const sessionStart: HookCallback = async (input) => {
    if (input.hook_event_name !== 'SessionStart' || input.source !== 'compact') return {};
    return {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: reminder },
    };
  };
  // Options
  hooks: {
    SessionStart: [{ hooks: [sessionStart] }];
  }
  ```

  No `matcher` needed. Callback hooks in `Options.hooks` did not see `startup` or `resume`, only
  `compact`.

- With `settingSources: []` and `tools: ['Read', 'Bash']`, nothing else was needed: no permission,
  no extra tool, no beta flag.
- Cost accounting needs no change: totals stay cumulative across compaction and resume, so the
  existing "difference to the previous result of the same session" rule holds (CTD-1).
- Context per turn drops sharply after a `compact_boundary`; a peak-context metric over a whole
  session stays below the window.

## Not verified

- Compaction while an MCP server (the specrun tools) is attached, and with `settingSources:
['project']`.
- A `compact_boundary` with `trigger: "manual"` (never occurs in task sessions).
- Compaction failing (`compact_result` other than `success`).
