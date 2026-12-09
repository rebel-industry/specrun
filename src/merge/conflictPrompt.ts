import type { MergeConflict } from './resolver.js';

/**
 * The first message of the Claude Code session that resolves a conflicted merge. The session
 * only resolves and stages: the verified merge checks the markers and commits (VMD-5).
 */
export function conflictPrompt(conflict: MergeConflict): string {
  const { branch, into, conflicts, again, checks } = conflict;
  const lines = [
    `\`${again}\` is merging ${branch} into ${into} and the merge stopped on conflicts in: ` +
      `${conflicts.join(', ')}. The merge is in progress in this checkout.`,
    '',
    'Resolve it:',
    '1. Look at what each side changed (`git log`, `git diff` against both parents) and resolve ' +
      'every conflict so that both changes keep their intent — not by picking one side unless ' +
      'the other is superseded. Ask me when the intent of a side is unclear.',
    '2. Make sure no conflict markers are left and stage the files.',
  ];
  if (checks.length > 0) {
    lines.push(
      `3. Run the checks and fix what fails: ${checks.map((c) => `\`${c}\``).join(', ')}.`,
    );
  }
  lines.push(
    `${checks.length > 0 ? 4 : 3}. Do not commit — specrun checks no markers are left, ` +
      'commits the merge, verifies and archives.',
    '   Do not push and do not abort the merge.',
    'When you are done, tell me to exit. Exiting with conflict markers left aborts the merge.',
  );
  return lines.join('\n');
}
