import type { MergeConflict } from './closeSpec.js';

export interface ConflictPromptInput {
  conflict: MergeConflict;
  /** The verify commands specrun runs after the merge, so the session can check its fix first. */
  checks: readonly string[];
}

/** The first message of the Claude Code session that resolves a conflicted close merge. */
export function conflictPrompt({ conflict, checks }: ConflictPromptInput): string {
  const { branch, into, conflicts, again } = conflict;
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
    `${checks.length > 0 ? 4 : 3}. Conclude the merge with \`git commit --no-edit\`. ` +
      'Do not push, do not abort the merge and do not change anything beyond it.',
    '',
    'When you are done, tell me to exit: specrun then verifies the merge and archives. ' +
      'Exiting with the merge unresolved aborts it.',
  );
  return lines.join('\n');
}
