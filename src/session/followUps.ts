// Fixed texts the runner sends when it resumes a task session (SRD-6, SRD-9).

import type { TaskBlock } from '../events/taskState.js';

const END_WITH_A_TOOL =
  'End the session by calling complete_task, or block_task if you cannot finish.';

/** `round` counts fix rounds from 1; the runner gives up after `maxRounds`. */
export function verifyFailedPrompt(summary: string, round: number, maxRounds: number): string {
  const last =
    round >= maxRounds ? ' This is the last round: if it fails again, the task is blocked.' : '';
  return [
    `Verification failed — fix round ${round} of ${maxRounds}.${last}`,
    'Fix the failures below in this session, run the failing checks yourself, then call ' +
      'complete_task again (with the full notes and deviations, including any new ones).',
    '',
    summary.trim(),
  ].join('\n');
}

export function limitResumePrompt(): string {
  return [
    'The session was paused because the plan usage limit was reached; the limit has reset.',
    'Continue the task where you stopped. A command that was running may not have finished — ' +
      'run it again. ' +
      END_WITH_A_TOOL,
  ].join('\n');
}

export function errorRetryPrompt(error: string): string {
  const shown = error.length > 200 ? `${error.slice(0, 200)}…` : error;
  return [
    `The session failed with a transient error: "${shown}"`,
    'The working tree is as you left it. Continue the task where you stopped. A command that ' +
      'was running may not have finished — run it again. ' +
      END_WITH_A_TOOL,
  ].join('\n');
}

/**
 * `conflicts` (RBD-17): files where parked work restored right before the interrupt clashed with
 * HEAD; their conflict markers are still in the tree.
 */
export function crashResumePrompt(conflicts: readonly string[] = []): string {
  const lines = ['The runner was interrupted while this session was running and has restarted.'];
  if (conflicts.length > 0) {
    lines.push(
      `Your parked work was restored into the working tree (unstaged) and conflicted with the ` +
        `current HEAD in: ${conflicts.join(', ')}. Resolve the conflict markers in these files first.`,
    );
  }
  lines.push(
    'The working tree is as you left it. Check its state (read-only git commands such as ' +
      '`git status` and `git diff` are fine), then continue the task. ' +
      END_WITH_A_TOOL,
  );
  return lines.join('\n');
}

/**
 * RBD-5 / RBD-6: `--retry-blocked` continues a blocked task. `conflicts` are the files where the
 * restored work clashed with HEAD; their conflict markers are still in the tree.
 */
export function blockRetryPrompt(
  block: TaskBlock,
  conflicts: readonly string[],
  restored: boolean,
): string {
  const lines = [
    `This task was blocked (source: ${block.source}): ${block.reason}`,
    restored
      ? 'It is being retried. The work that was parked when it was blocked has been restored ' +
        'into the working tree (unstaged).'
      : 'It is being retried. Nothing was parked when it was blocked: the working tree is as ' +
        'the previous attempt left it at HEAD.',
  ];
  if (conflicts.length > 0) {
    lines.push(
      `Restoring the work conflicted with the current HEAD in: ${conflicts.join(', ')}. ` +
        'Resolve the conflict markers in these files first.',
    );
  }
  lines.push(
    'Re-read the task brief: it may have changed since. Check the work against it, then ' +
      'finish the task. ' +
      END_WITH_A_TOOL,
  );
  return lines.join('\n');
}

export function noCallNudgePrompt(): string {
  return [
    'You ended without calling complete_task or block_task — nothing was recorded.',
    'If the task is done, call complete_task now. If it is not, finish it first. ' +
      'If you cannot finish it, call block_task with the exact reason.',
  ].join('\n');
}

const END_MERGE_WITH_A_TOOL =
  'Do not stage or commit. End the session by calling complete_task when the conflicts are ' +
  'resolved, or block_task if you cannot resolve them.';

/** The merge session continues after a plan usage limit reset. */
export function mergeLimitResumePrompt(): string {
  return [
    'The session was paused because the plan usage limit was reached; the limit has reset.',
    'Continue resolving the conflicts where you stopped. A command that was running may not ' +
      'have finished — run it again. ' +
      END_MERGE_WITH_A_TOOL,
  ].join('\n');
}

/** The merge session continues after a transient error. */
export function mergeErrorRetryPrompt(error: string): string {
  const shown = error.length > 200 ? `${error.slice(0, 200)}…` : error;
  return [
    `The session failed with a transient error: "${shown}"`,
    'The working tree is as you left it. Continue resolving the conflicts where you stopped. ' +
      'A command that was running may not have finished — run it again. ' +
      END_MERGE_WITH_A_TOOL,
  ].join('\n');
}

/** Sent once, in the same session, when the merge session ended without a tool call. */
export function mergeReminderPrompt(): string {
  return [
    'You ended without calling complete_task or block_task — nothing was recorded.',
    'If the conflicts are resolved, call complete_task now. If they are not, resolve them ' +
      'first. If you cannot resolve them, call block_task with the exact reason. Do not stage ' +
      'or commit.',
  ].join('\n');
}

/**
 * `run --all` (SRD-31): merging the base into the shared branch stopped on conflicts. The runner
 * stages and commits the merge after the session (SRD-6), then verifies it.
 */
export function mergeConflictPrompt(
  base: string,
  branch: string,
  conflicts: readonly string[],
  checks: readonly string[],
): string {
  const run = checks.length === 0 ? '' : ` Then run ${checks.map((c) => `\`${c}\``).join(', ')}.`;
  return [
    `Before the next spec runs, specrun merges ${base} into ${branch}. The merge stopped on ` +
      `conflicts in: ${conflicts.join(', ')}. It is in progress in this working tree.`,
    'Resolve every conflict so that both sides keep their intent — look at what each side ' +
      'changed (read-only git commands such as `git log`, `git diff` and `git show` are fine) ' +
      'and pick one side only where the other is superseded. Leave no conflict markers and ' +
      `change nothing beyond what the merge needs.${run}`,
    'Do not stage, commit or abort: the runner commits the merge and verifies it after you. ' +
      'Call complete_task when the conflicts are resolved, or block_task if you cannot resolve ' +
      'them — the merge is aborted then.',
  ].join('\n');
}
