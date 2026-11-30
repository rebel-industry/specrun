import type { VerifyStep } from '../../verify/verify.js';
import {
  defaultAnswers,
  type CheckResult,
  type Existing,
  type ProjectDefaults,
  type WizardAnswers,
} from '../configWizard.js';
import { DEFAULT_INDEX_FILE } from '../../config/configSchema.js';
import type { Prompter } from '../prompter.js';
import { askAfterRun, afterRunSummary } from './afterRun.js';
import { askDocs, docsSummary } from './docs.js';
import { askPrettier, prettierSummary } from './prettier.js';
import { askLimits, limitsSummary } from './limits.js';
import { askProjects, projectsSummary } from './projects.js';
import { editVerifySteps, verifySummary } from './verify.js';
import { askWorkspace, workspaceSummary } from './workspace.js';

export interface WizardInput {
  prompter: Prompter;
  defaults: ProjectDefaults;
  existing: Existing;
  repoRoot: string;
  write: (text: string) => void;
  check: (steps: readonly VerifyStep[]) => Promise<CheckResult>;
}

async function askPrettierChoice(input: WizardInput, answers: WizardAnswers): Promise<void> {
  await askPrettier(input, answers, input.existing.indexFile ?? DEFAULT_INDEX_FILE);
}

async function askVerify(input: WizardInput, answers: WizardAnswers): Promise<void> {
  if (!input.defaults.checkFound && input.existing.verify === undefined) {
    input.write('No check, typecheck, lint or test script found in package.json.\n');
  }
  await editVerifySteps(input.prompter, answers, input.write);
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
    await editVerifySteps(prompter, answers, write);
  }
}

/** First run: every section in the order they depend on each other. */
export async function walkFirstRun(input: WizardInput): Promise<WizardAnswers> {
  const answers = defaultAnswers(input.defaults, input.existing);
  await askWorkspace(input, answers);
  if (await input.prompter.confirm('Is this a monorepo with several apps?', false)) {
    await askProjects(input, answers);
  }
  await askVerify(input, answers);
  await askDocs(input, answers);
  if (input.defaults.prettier) await askPrettierChoice(input, answers);
  await askLimits(input.prompter, answers);
  await askAfterRun(input.prompter, answers);
  await tryCheck(input, answers);
  return answers;
}

const DONE = '7';
// A letter keeps the numbers of the other items stable; shown only for repos with Prettier.
const PRETTIER = 'p';

/** Re-run: repeats the section menu until Done; nothing is written by it. */
export async function runMenu(input: WizardInput): Promise<WizardAnswers> {
  const answers = defaultAnswers(input.defaults, input.existing);
  input.write('specrun.config.json exists — pick what to change.\n');
  for (;;) {
    const options = [
      { key: '1', label: `Workspace     ${workspaceSummary(answers)}` },
      { key: '2', label: `Verify steps  ${verifySummary(answers)}` },
      { key: '3', label: `Limits        ${limitsSummary(answers)}` },
      { key: '4', label: `Docs          ${docsSummary(input.repoRoot, answers)}` },
      { key: '5', label: `Projects      ${projectsSummary(answers)}` },
      { key: '6', label: `After a run   ${afterRunSummary(answers)}` },
      ...(input.defaults.prettier
        ? [{ key: PRETTIER, label: `Prettier      ${prettierSummary(answers)}` }]
        : []),
      { key: DONE, label: 'Done — write and exit' },
    ];
    const choice = await input.prompter.choose('Choice', options, DONE);
    if (choice === '1') await askWorkspace(input, answers);
    else if (choice === '2') await askVerify(input, answers);
    else if (choice === '3') await askLimits(input.prompter, answers);
    else if (choice === '4') await askDocs(input, answers);
    else if (choice === '5') await askProjects(input, answers);
    else if (choice === '6') await askAfterRun(input.prompter, answers);
    else if (choice === PRETTIER) await askPrettierChoice(input, answers);
    else return answers;
  }
}
