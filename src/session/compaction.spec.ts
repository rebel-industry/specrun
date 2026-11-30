import type { SessionStartHookInput } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { COMPACTION_INTRO, compactionHook, compactionOptions } from './compaction.js';

const TASK_PROMPT = '# How a specrun task works\n\n# INV-4 — Export invoices as CSV\n';

const sessionStart = (source: SessionStartHookInput['source']): SessionStartHookInput => ({
  session_id: 'session-1',
  transcript_path: '/home/dev/.claude/projects/billing/session-1.jsonl',
  cwd: '/work/billing',
  hook_event_name: 'SessionStart',
  source,
});

const call = (input: SessionStartHookInput) =>
  compactionHook(TASK_PROMPT)(input, undefined, { signal: new AbortController().signal });

describe('compactionHook (CTD-6)', () => {
  it('returns the intro line and the unchanged task prompt after a compaction', async () => {
    expect(await call(sessionStart('compact'))).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `${COMPACTION_INTRO}\n\n${TASK_PROMPT}`,
      },
    });
    expect(COMPACTION_INTRO).toBe(
      'The conversation was compacted. Your task prompt, unchanged, follows; work already done ' +
        'is in the worktree (`git status`, `git diff`).',
    );
  });

  it.each(['startup', 'resume', 'clear', 'fork'] as const)('returns nothing for %s', async (s) => {
    expect(await call(sessionStart(s))).toEqual({});
  });
});

describe('compactionOptions (CTD-5)', () => {
  it('sets the compaction window and one SessionStart hook', () => {
    const options = compactionOptions({ window: 150_000, taskPrompt: TASK_PROMPT });
    expect(options.settings).toEqual({ autoCompactWindow: 150_000 });
    expect(options.hooks?.SessionStart).toHaveLength(1);
    expect(options.hooks?.SessionStart?.[0]?.hooks).toHaveLength(1);
  });

  it('adds nothing without compaction', () => {
    expect(compactionOptions(null)).toEqual({});
  });
});
