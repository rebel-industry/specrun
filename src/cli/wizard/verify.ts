import type { VerifyStep } from '../../verify/verify.js';
import type { WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

export type StepScope = 'task' | 'final';

export interface StepDraft {
  step: VerifyStep;
  scope: StepScope;
}

const NO_PROJECTS = '-';

async function askNonEmpty(
  prompter: Prompter,
  question: string,
  fallback: string,
): Promise<string> {
  for (;;) {
    const answer = await prompter.text(question, fallback);
    if (answer !== '') return answer;
  }
}

async function askProjects(
  prompter: Prompter,
  projectNames: readonly string[],
  fallback: readonly string[] | undefined,
): Promise<string[] | undefined> {
  const preset = fallback === undefined || fallback.length === 0 ? NO_PROJECTS : fallback.join(',');
  for (;;) {
    const answer = await prompter.text('Projects (comma-separated, - for none)', preset);
    if (answer === NO_PROJECTS) return undefined;
    const names = answer
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name !== '');
    if (names.length > 0 && names.every((name) => projectNames.includes(name))) return names;
  }
}

async function askScope(prompter: Prompter, fallback: StepScope): Promise<StepScope> {
  for (;;) {
    const answer = await prompter.text(
      'Run after each task or only at the end? (task/final)',
      fallback,
    );
    if (answer === 'task' || answer === 'final') return answer;
  }
}

/**
 * The questions of one step (MRD-19), shared with the per-project steps of the Projects section.
 * Projects are asked in project mode only; `prefill` carries the current values when editing.
 */
export async function askStep(
  prompter: Prompter,
  projectNames: readonly string[],
  prefill?: Partial<StepDraft> & { projects?: readonly string[] },
): Promise<StepDraft> {
  const name = await askNonEmpty(prompter, 'Step name', prefill?.step?.name ?? '');
  const command = await askNonEmpty(prompter, 'Command', prefill?.step?.command ?? '');
  const projects =
    projectNames.length > 0
      ? await askProjects(prompter, projectNames, prefill?.projects ?? prefill?.step?.projects)
      : prefill?.step?.projects;
  const scope = await askScope(prompter, prefill?.scope ?? 'task');
  const step: VerifyStep = { name, command };
  if (projects !== undefined) step.projects = projects;
  return { step, scope };
}

interface Listed {
  step: VerifyStep;
  scope: StepScope;
}

function listed(answers: WizardAnswers): Listed[] {
  return [
    ...answers.verify.map((step) => ({ step, scope: 'task' as const })),
    ...(answers.verifyFinal ?? []).map((step) => ({ step, scope: 'final' as const })),
  ];
}

function projectNamesOf(answers: WizardAnswers): string[] {
  const names: string[] = [];
  for (const project of answers.projects ?? []) {
    const name = (project as { name?: unknown } | null)?.name;
    if (typeof name === 'string') names.push(name);
  }
  return names;
}

function render(answers: WizardAnswers, projectMode: boolean): string {
  const line = (item: Listed, n: number): string => {
    const projects =
      projectMode && item.step.projects ? `  [${item.step.projects.join(', ')}]` : '';
    return `  ${n}) ${item.step.name}  ${item.step.command}${projects}\n`;
  };
  const items = listed(answers);
  const taskCount = answers.verify.length;
  let text = 'Verify steps (per task)\n';
  text += items
    .slice(0, taskCount)
    .map((item, i) => line(item, i + 1))
    .join('');
  if (items.length > taskCount) {
    text += 'Final steps\n';
    text += items
      .slice(taskCount)
      .map((item, i) => line(item, taskCount + i + 1))
      .join('');
  }
  return text;
}

function setLists(answers: WizardAnswers, task: VerifyStep[], final: VerifyStep[]): void {
  answers.verify = task;
  if (final.length > 0 || answers.verifyFinal !== undefined) answers.verifyFinal = final;
}

function listOf(answers: WizardAnswers, scope: StepScope): VerifyStep[] {
  return scope === 'task' ? [...answers.verify] : [...(answers.verifyFinal ?? [])];
}

async function pickStep(
  prompter: Prompter,
  answers: WizardAnswers,
  question: string,
): Promise<Listed | undefined> {
  const items = listed(answers);
  if (items.length === 0) return undefined;
  for (;;) {
    const answer = await prompter.text(question, '');
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1];
  }
}

async function addStep(
  prompter: Prompter,
  answers: WizardAnswers,
  projectNames: readonly string[],
): Promise<void> {
  const draft = await askStep(prompter, projectNames);
  const task = listOf(answers, 'task');
  const final = listOf(answers, 'final');
  (draft.scope === 'task' ? task : final).push(draft.step);
  setLists(answers, task, final);
}

async function editStep(
  prompter: Prompter,
  answers: WizardAnswers,
  projectNames: readonly string[],
): Promise<void> {
  const picked = await pickStep(prompter, answers, 'Edit which step (number)');
  if (picked === undefined) return;
  const draft = await askStep(prompter, projectNames, picked);
  const task = listOf(answers, 'task');
  const final = listOf(answers, 'final');
  const from = picked.scope === 'task' ? task : final;
  const index = from.indexOf(picked.step);
  if (draft.scope === picked.scope) from[index] = draft.step;
  else {
    from.splice(index, 1);
    (draft.scope === 'task' ? task : final).push(draft.step);
  }
  setLists(answers, task, final);
}

async function removeStep(prompter: Prompter, answers: WizardAnswers): Promise<void> {
  const picked = await pickStep(prompter, answers, 'Remove which step (number)');
  if (picked === undefined) return;
  if (!(await prompter.confirm(`Remove step "${picked.step.name}"?`, false))) return;
  setLists(
    answers,
    answers.verify.filter((step) => step !== picked.step),
    (answers.verifyFinal ?? []).filter((step) => step !== picked.step),
  );
}

async function moveStep(prompter: Prompter, answers: WizardAnswers): Promise<void> {
  const picked = await pickStep(prompter, answers, 'Move which step (number)');
  if (picked === undefined) return;
  const list = listOf(answers, picked.scope);
  const from = list.indexOf(picked.step);
  let position: number;
  for (;;) {
    const answer = Number(await prompter.text('New position', String(from + 1)));
    if (Number.isInteger(answer) && answer >= 1 && answer <= list.length) {
      position = answer;
      break;
    }
  }
  list.splice(from, 1);
  list.splice(position - 1, 0, picked.step);
  if (picked.scope === 'task') setLists(answers, list, listOf(answers, 'final'));
  else setLists(answers, listOf(answers, 'task'), list);
}

/** The verify steps as an editable list (MRD-19); returns on Back once a per-task step exists. */
export async function editVerifySteps(
  prompter: Prompter,
  answers: WizardAnswers,
  write: (text: string) => void,
): Promise<void> {
  const projectNames = projectNamesOf(answers);
  const options = [
    { key: 'a', label: 'Add' },
    { key: 'e', label: 'Edit' },
    { key: 'r', label: 'Remove' },
    { key: 'm', label: 'Move' },
    { key: 'b', label: 'Back' },
  ];
  for (;;) {
    write(render(answers, projectNames.length > 0));
    const choice = await prompter.choose('Choice', options, 'b');
    if (choice === 'a') await addStep(prompter, answers, projectNames);
    else if (choice === 'e') await editStep(prompter, answers, projectNames);
    else if (choice === 'r') await removeStep(prompter, answers);
    else if (choice === 'm') await moveStep(prompter, answers);
    else if (answers.verify.length === 0) {
      write('At least one per-task step is needed — add one.\n');
      await addStep(prompter, answers, projectNames);
    } else return;
  }
}

export function verifySummary(answers: WizardAnswers): string {
  const steps = `${answers.verify.length} ${answers.verify.length === 1 ? 'step' : 'steps'}`;
  const final = answers.verifyFinal?.length ?? 0;
  return `${steps}, ${final} final`;
}
