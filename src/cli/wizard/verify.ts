import type { VerifyStep } from '../../verify/verify.js';
import type { WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

export async function askCheck(prompter: Prompter, current: VerifyStep[]): Promise<VerifyStep[]> {
  if (current.length > 1) {
    const names = current.map((step) => step.name).join(', ');
    if (await prompter.confirm(`Keep the ${current.length} verify steps (${names})?`, true)) {
      return current;
    }
  }
  const fallback = current.length === 1 ? (current[0]?.command ?? '') : '';
  const command = await prompter.text('Check command run after each task', fallback);
  return [{ name: current.length === 1 ? (current[0]?.name ?? 'check') : 'check', command }];
}

export function verifySummary(answers: WizardAnswers): string {
  const steps = `${answers.verify.length} ${answers.verify.length === 1 ? 'step' : 'steps'}`;
  const final = answers.verifyFinal?.length ?? 0;
  return final > 0 ? `${steps}, ${final} final` : steps;
}
