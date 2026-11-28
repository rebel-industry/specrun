import type { History } from '../archive/history.js';

const COMMAND = '/specrun:improve-codebase-architecture';
const SHORT_SHA_LENGTH = 7;

/**
 * IMD-4: the first message of an improve session. `rangeStart` is the planning commit of the
 * oldest listed spec; null leaves the git line out.
 */
export function improveMessage(histories: readonly History[], rangeStart: string | null): string {
  if (histories.length === 0) return COMMAND;
  const specs = histories.map((h) => {
    const projects = h.projects.length > 0 ? ` [${h.projects.join(', ')}]` : '';
    return `- ${h.spec} — ${h.title}${projects}`;
  });
  const lines = [
    `${COMMAND} Focus hint — a starting point, not a limit:`,
    `look first at the code the last ${histories.length} merged specs changed, and follow the friction`,
    'wherever it leads.',
    '',
    'Specs, newest first:',
    ...specs,
    ...(rangeStart === null
      ? []
      : [`Their changes: git log --oneline --stat ${rangeStart.slice(0, SHORT_SHA_LENGTH)}..HEAD`]),
  ];
  return lines.join('\n');
}
