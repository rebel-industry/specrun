import { clockTime } from './eventLines.js';

/**
 * Prefixes every non-empty line with the clock time, as the run log does, so a console scrolled
 * back after an unattended run shows when each step happened.
 */
export function stamped(at: Date, text: string): string {
  const time = clockTime(at);
  return text.replace(/^(?=.)/gm, `${time} `);
}
