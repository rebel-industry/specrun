import type { Improvement, ImproveStats } from '../../src/events/eventSchema.js';

/** A realistic improvement finding of an improve session (IMD-15). */
export function improvementFinding(
  title: string,
  overrides: Partial<Improvement> = {},
): Improvement {
  return {
    title,
    files: ['src/cart/totals.ts'],
    features: ['checkout/cart'],
    problem: 'Tax and discount rules are spread over three modules.',
    solution: 'Move pricing rules behind one PricingPolicy module.',
    benefit: 'One place to change when a new tax rule ships.',
    sketch: {
      before: 'cart -> tax\ncart -> discount',
      after: 'cart -> pricing -> {tax, discount}',
    },
    strength: 'strong',
    size: 'M',
    deviations: [],
    ...overrides,
  };
}

/** Fields of an `improve.finished` event, for `eventLine`. */
export function improveFinishedFields(
  outcome: 'reported' | 'failed' | 'stopped',
  improvements: Improvement[],
  stats: ImproveStats | null = null,
): Record<string, unknown> {
  return {
    t: 'improve.finished',
    outcome,
    ...(outcome === 'failed' ? { error: 'session crashed' } : {}),
    sessionId: 's-improve',
    model: 'opus',
    improvements,
    stats,
  };
}

export const IMPROVE_STATS: ImproveStats = {
  turns: 24,
  peakContext: 90_000,
  inputTokens: 1_000,
  outputTokens: 5_000,
  cacheRead: 170_000,
  cacheWrite: 4_000,
  costUsd: 2.4,
  durationMs: 900_000,
};
