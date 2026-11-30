import type { History } from '../archive/history.js';
import type { RunHistory } from '../cli/specInputs.js';
import { improvementEntries, type ImprovementEntry } from './improvements.js';

/**
 * IMD-21: improvements of the loaded specs, live ones first, then archived ones; unreviewed
 * only unless `includeReviewed`. A deviation kind filter leaves improvements out.
 */
export function selectImprovements(
  history: Pick<RunHistory, 'inputs'> & { archived: readonly History[] },
  kind: string | undefined,
  includeReviewed: boolean,
): ImprovementEntry[] {
  if (kind !== undefined) return [];
  return [
    ...improvementEntries(history.inputs),
    ...history.archived.flatMap((h) => h.improvements),
  ].filter((e) => includeReviewed || !e.reviewed);
}
