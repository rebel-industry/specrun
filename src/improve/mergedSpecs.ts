import type { History } from '../archive/history.js';

/** IMD-1: archived, merged (not shelved) and with at least one sample; newest archive first. */
export function mergedSpecs(histories: readonly History[]): History[] {
  return histories
    .filter((h) => h.outcome.kind === 'merged' && h.samples.length > 0)
    .sort((a, b) => Date.parse(b.archivedAt) - Date.parse(a.archivedAt));
}

/** IMD-2: a multiple of `every` was crossed; true once even when several were. */
export function offerDue(input: { after: number; added: number; every: number }): boolean {
  const { after, added, every } = input;
  return Math.floor((after - added) / every) < Math.floor(after / every);
}

/** IMD-8: merged specs until the next multiple of `every` (a full `every` right at a multiple). */
export function specsUntilOffer(count: number, every: number): number {
  return every - (count % every);
}

/** The `n` newest merged specs. */
export function lastMerged(histories: readonly History[], n: number): History[] {
  return mergedSpecs(histories).slice(0, n);
}
