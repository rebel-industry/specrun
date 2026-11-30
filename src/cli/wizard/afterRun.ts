import { SilentWindowSchema, type SilentWindow } from '../../config/configSchema.js';
import type { WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

const NEVER = '-';

function formatWindow(window: SilentWindow | null): string {
  return window === null ? NEVER : `${window.from}-${window.to}`;
}

/** `undefined`: not a valid window, ask again. */
function parseWindow(input: string): SilentWindow | null | undefined {
  if (input === NEVER) return null;
  const [from, to, ...rest] = input.split('-');
  if (rest.length > 0) return undefined;
  const parsed = SilentWindowSchema.safeParse({ from: from?.trim(), to: to?.trim() });
  return parsed.success ? parsed.data : undefined;
}

async function askWindow(
  prompter: Prompter,
  current: SilentWindow | null,
): Promise<SilentWindow | null> {
  for (;;) {
    const answer = await prompter.text(
      'No sound between (HH:MM-HH:MM, - for never silent)',
      formatWindow(current),
    );
    const window = parseWindow(answer.trim());
    if (window !== undefined) return window;
  }
}

async function askInterval(prompter: Prompter, current: number | null): Promise<number | null> {
  for (;;) {
    const answer = (
      await prompter.text(
        'Offer improve every … merged specs (- for never)',
        current === null ? NEVER : String(current),
      )
    ).trim();
    if (answer === NEVER) return null;
    const count = Number(answer);
    if (/^\d+$/.test(answer) && count > 0) return count;
  }
}

export async function askAfterRun(prompter: Prompter, answers: WizardAnswers): Promise<void> {
  answers.chimeOnFinish = await prompter.confirm(
    'Play a sound when a run ends',
    answers.chimeOnFinish,
  );
  if (answers.chimeOnFinish) {
    answers.chimeSilentBetween = await askWindow(prompter, answers.chimeSilentBetween ?? null);
  }
  answers.improveAfterRun = await prompter.confirm(
    'Run improve after every complete run',
    answers.improveAfterRun,
  );
  answers.improveEvery = await askInterval(prompter, answers.improveEvery);
}

export function afterRunSummary(answers: WizardAnswers): string {
  const onOff = (value: boolean): string => (value ? 'on' : 'off');
  const offer =
    answers.improveEvery === null
      ? 'no improve offer'
      : `offer every ${answers.improveEvery} specs`;
  return `chime ${onOff(answers.chimeOnFinish)}, improve after run ${onOff(answers.improveAfterRun)}, ${offer}`;
}
