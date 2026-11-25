import type { WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

async function askPercent(prompter: Prompter, question: string, fallback: number): Promise<number> {
  for (;;) {
    const answer = Number(await prompter.text(question, String(fallback)));
    if (Number.isFinite(answer) && answer >= 0 && answer <= 100) return answer;
  }
}

export async function askLimits(prompter: Prompter, answers: WizardAnswers): Promise<void> {
  answers.limits.sessionMinLeft = await askPercent(
    prompter,
    'Wait before a task while the 5-hour window has less than … % left',
    answers.limits.sessionMinLeft,
  );
  answers.limits.weeklyMinLeft = await askPercent(
    prompter,
    'Stop the run while the weekly window has less than … % left',
    answers.limits.weeklyMinLeft,
  );
}

export function limitsSummary(answers: WizardAnswers): string {
  return `${answers.limits.sessionMinLeft} % / ${answers.limits.weeklyMinLeft} %`;
}
