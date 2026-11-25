import type { VerifyStep } from '../../verify/verify.js';
import {
  defaultAnswers,
  type CheckResult,
  type Existing,
  type ProjectDefaults,
  type WizardAnswers,
} from '../configWizard.js';
import type { Prompter } from '../prompter.js';
import { askLimits, limitsSummary } from './limits.js';
import { askCheck, verifySummary } from './verify.js';
import { askWorkspace, workspaceSummary } from './workspace.js';

export interface WizardInput {
  prompter: Prompter;
  defaults: ProjectDefaults;
  existing: Existing;
  write: (text: string) => void;
  check: (steps: readonly VerifyStep[]) => Promise<CheckResult>;
}

async function askVerify(input: WizardInput, answers: WizardAnswers): Promise<void> {
  if (!input.defaults.checkFound && input.existing.verify === undefined) {
    input.write('No check, typecheck, lint or test script found in package.json.\n');
  }
  answers.verify = await askCheck(input.prompter, answers.verify);
}

/** A typo in the check would otherwise surface only after the first task's agent session. */
async function tryCheck(input: WizardInput, answers: WizardAnswers): Promise<void> {
  const { prompter, write } = input;
  while (await prompter.confirm('Run the check now?', true)) {
    write(`running ${answers.verify.map((step) => step.command).join(' → ')} …\n`);
    const result = await input.check(answers.verify);
    const seconds = Math.round(result.durationMs / 1000);
    if (result.ok) {
      write(`✔ check passed (${seconds}s)\n`);
      break;
    }
    write(`✖ check failed (${seconds}s):\n${result.tail.map((line) => `  ${line}`).join('\n')}\n`);
    if (!(await prompter.confirm('Change the check command?', true))) break;
    answers.verify = await askCheck(prompter, [
      { name: 'check', command: answers.verify.map((step) => step.command).join(' && ') },
    ]);
  }
}

/** First run: every section in the order they depend on each other. */
export async function walkFirstRun(input: WizardInput): Promise<WizardAnswers> {
  const answers = defaultAnswers(input.defaults, input.existing);
  await askWorkspace(input, answers);
  await askVerify(input, answers);
  await askLimits(input.prompter, answers);
  await tryCheck(input, answers);
  return answers;
}

const DONE = '4';

/** Re-run: repeats the section menu until Done; nothing is written by it. */
export async function runMenu(input: WizardInput): Promise<WizardAnswers> {
  const answers = defaultAnswers(input.defaults, input.existing);
  input.write('specrun.config.json exists — pick what to change.\n');
  for (;;) {
    const options = [
      { key: '1', label: `Workspace     ${workspaceSummary(answers)}` },
      { key: '2', label: `Verify steps  ${verifySummary(answers)}` },
      { key: '3', label: `Limits        ${limitsSummary(answers)}` },
      { key: DONE, label: 'Done — write and exit' },
    ];
    const choice = await input.prompter.choose('Choice', options, DONE);
    if (choice === '1') await askWorkspace(input, answers);
    else if (choice === '2') await askVerify(input, answers);
    else if (choice === '3') await askLimits(input.prompter, answers);
    else return answers;
  }
}
