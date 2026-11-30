import type { Improvement, ImproveStats } from '../../src/events/eventSchema.js';
import type { ReportedImprovement } from '../../src/session/specrunTools.js';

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

/** A valid improvement as the improve session reports it: a finding plus its spec. */
export function reportedImprovement(
  overrides: Partial<ReportedImprovement> = {},
): ReportedImprovement {
  return {
    ...improvementFinding('Deepen the session module behind one tool registry', {
      files: ['src/session/sdkSession.ts', 'src/session/specrunTools.ts'],
      features: ['run/orchestration'],
      problem: 'Each session kind wires its MCP server and built-in tools by hand.',
      solution: 'One registry maps a session kind to its tools; sdkSession asks it.',
      benefit: 'A new session kind is one entry; callers learn one interface.',
      sketch: { before: 'runner -> sdkSession -> specrunTools', after: 'runner -> sessionKinds' },
      strength: 'worth-exploring',
      deviations: ['3f9a1c2b7d4e'],
    }),
    spec: '008-improve',
    ...overrides,
  };
}
