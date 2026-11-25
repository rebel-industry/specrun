import type { Existing, ProjectDefaults, WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

async function askSpecsDir(prompter: Prompter, fallback: string): Promise<string> {
  for (;;) {
    // `spec/` would print as `spec//` wherever the folder is named.
    const answer = (await prompter.text('Folder with the specs', fallback)).replace(/\/+$/, '');
    if (answer !== '') return answer;
  }
}

export interface WorkspaceInput {
  prompter: Prompter;
  defaults: ProjectDefaults;
  existing: Existing;
  write: (text: string) => void;
}

/** Specs folder, worktree, copied files and setup command. */
export async function askWorkspace(input: WorkspaceInput, answers: WizardAnswers): Promise<void> {
  const { prompter, defaults, write } = input;
  answers.specsDir = await askSpecsDir(prompter, answers.specsDir);

  write('Run each spec in its own git worktree? With "no" it runs in this checkout on the\n');
  write('spec branch: the checkout must be clean and you should not edit it during a run.\n');
  answers.worktree = await prompter.confirm('Use a worktree', answers.worktree);
  if (!answers.worktree) return;

  const offered = [...new Set([...answers.worktreeFiles, ...defaults.envFiles])].sort();
  if (offered.length > 0) {
    const copy = await prompter.confirm(
      `Copy ignored files into new worktrees (${offered.join(', ')})?`,
      input.existing.worktreeFiles === undefined || answers.worktreeFiles.length > 0,
    );
    answers.worktreeFiles = copy ? offered : [];
  }
  const setup = await prompter.text(
    'Setup command for a new worktree (- for none)',
    answers.setup ?? '-',
  );
  answers.setup = setup === '-' ? null : setup;
}

export function workspaceSummary(answers: WizardAnswers): string {
  if (!answers.worktree) return 'no worktree';
  const parts = ['worktree'];
  if (answers.setup !== null) parts.push('setup');
  if (answers.worktreeFiles.length > 0) parts.push(`${answers.worktreeFiles.length} copied files`);
  return parts.join(', ');
}
