import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk';
import type { SegmentCompaction } from './agentSession.js';

/** CTD-6: precedes the task prompt the agent gets back after a compaction. */
export const COMPACTION_INTRO =
  'The conversation was compacted. Your task prompt, unchanged, follows; work already done is ' +
  'in the worktree (`git status`, `git diff`).';

/** The context put back after a compaction: the intro line, then the unchanged task prompt. */
export function compactionReminder(taskPrompt: string): string {
  return `${COMPACTION_INTRO}\n\n${taskPrompt}`;
}

/**
 * `SessionStart` hook that answers only source `compact` (docs/spikes/compaction.md): callback
 * hooks never saw `startup` or `resume`, but answering those would duplicate the prompt.
 */
export function compactionHook(taskPrompt: string): HookCallback {
  const additionalContext = compactionReminder(taskPrompt);
  return async (input) => {
    if (input.hook_event_name !== 'SessionStart' || input.source !== 'compact') return {};
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } };
  };
}

/**
 * The `Options` fields that make a session compact at `window` (CTD-5). Passed on every segment,
 * a resumed one too: the SDK does not remember them across `resume`.
 */
export function compactionOptions(
  compaction: SegmentCompaction | null,
): Pick<Options, 'settings' | 'hooks'> {
  if (compaction === null) return {};
  return {
    settings: { autoCompactWindow: compaction.window },
    hooks: { SessionStart: [{ hooks: [compactionHook(compaction.taskPrompt)] }] },
  };
}
