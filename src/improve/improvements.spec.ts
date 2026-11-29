import { describe, expect, it } from 'vitest';
import { EventSchema, type Improvement, type SpecrunEvent } from '../events/eventSchema.js';
import { deriveState } from '../events/taskState.js';
import type { Spec } from '../spec/specSchema.js';
import type { SpecInput } from '../stats/aggregate.js';
import { eventLine } from '../../test/fixtures/specRepo.js';
import { improvementEntries, improvementId } from './improvements.js';

const spec: Spec = {
  title: 'Checkout',
  tasks: [{ id: 'CO-1', title: 'Cart totals', phase: 1, needs: [], model: 'default', size: 'S' }],
};

function finding(title: string, overrides: Partial<Improvement> = {}): Improvement {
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
    deviations: ['a1b2c3d4e5f6'],
    ...overrides,
  };
}

function improveFinished(
  outcome: 'reported' | 'failed' | 'stopped',
  improvements: Improvement[],
): Record<string, unknown> {
  return {
    t: 'improve.finished',
    outcome,
    ...(outcome === 'failed' ? { error: 'session crashed' } : {}),
    sessionId: 's-improve',
    model: 'opus',
    improvements,
    stats: null,
  };
}

function reviewed(...ids: string[]): Record<string, unknown> {
  return { t: 'improvements.reviewed', improvements: ids };
}

function input(...events: Record<string, unknown>[]): SpecInput {
  const parsed = parseEventsOf(events);
  return { name: 'checkout', spec, state: deriveState(spec, parsed), events: parsed };
}

function parseEventsOf(events: Record<string, unknown>[]): SpecrunEvent[] {
  return events.map((e) => EventSchema.parse(JSON.parse(eventLine(e))));
}

describe('improve events', () => {
  it('round-trip through EventSchema', () => {
    const events = [
      {
        ...improveFinished('reported', [finding('Extract a pricing policy')]),
        account: 'work',
        stats: {
          turns: 20,
          peakContext: 80_000,
          inputTokens: 1_000,
          outputTokens: 4_000,
          cacheRead: 140_000,
          cacheWrite: 5_000,
          costUsd: 2.1,
          durationMs: 9e5,
        },
      },
      improveFinished('failed', []),
      reviewed('a1b2c3d4e5f6'),
    ];
    for (const e of events) {
      const line = eventLine(e);
      expect(EventSchema.parse(JSON.parse(line))).toEqual(JSON.parse(line));
    }
  });

  it('rejects an empty review and a finding without files', () => {
    expect(EventSchema.safeParse(JSON.parse(eventLine(reviewed()))).success).toBe(false);
    const noFiles = improveFinished('reported', [
      finding('Extract a pricing policy', { files: [] }),
    ]);
    expect(EventSchema.safeParse(JSON.parse(eventLine(noFiles))).success).toBe(false);
  });
});

describe('improvementId', () => {
  it('depends on title, files and problem only', () => {
    const base = finding('Extract a pricing policy');
    const id = improvementId(base);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    const reworded = finding(base.title, {
      solution: 'Keep the modules and add a shared rules table.',
      strength: 'speculative',
      deviations: [],
    });
    expect(improvementId(reworded)).toBe(id);
    expect(improvementId({ ...base, title: 'Split the cart module' })).not.toBe(id);
    expect(improvementId({ ...base, files: ['src/cart/tax.ts'] })).not.toBe(id);
    expect(improvementId({ ...base, problem: 'Totals are computed twice.' })).not.toBe(id);
  });
});

describe('improvementEntries', () => {
  const pricing = finding('Extract a pricing policy');
  const shipping = finding('Inline the shipping adapter', { strength: 'worth-exploring' });

  it('is empty without improve events', () => {
    expect(improvementEntries([input()])).toEqual([]);
  });

  it('lists the findings of the reported event in their order with spec and id', () => {
    expect(improvementEntries([input(improveFinished('reported', [pricing, shipping]))])).toEqual([
      { ...pricing, spec: 'checkout', id: improvementId(pricing), reviewed: false },
      { ...shipping, spec: 'checkout', id: improvementId(shipping), reviewed: false },
    ]);
  });

  it('replaces earlier findings with a later reported event', () => {
    const entries = improvementEntries([
      input(improveFinished('reported', [pricing]), improveFinished('reported', [shipping])),
    ]);
    expect(entries.map((e) => e.title)).toEqual([shipping.title]);
  });

  it('keeps earlier findings after a failed or stopped event', () => {
    for (const outcome of ['failed', 'stopped'] as const) {
      const entries = improvementEntries([
        input(improveFinished('reported', [pricing]), improveFinished(outcome, [shipping])),
      ]);
      expect(entries.map((e) => e.title)).toEqual([pricing.title]);
    }
  });

  it('marks reviewed ids, also when an identical finding is reported again', () => {
    const entries = improvementEntries([
      input(
        improveFinished('reported', [pricing, shipping]),
        reviewed(improvementId(pricing)),
        improveFinished('reported', [pricing, shipping]),
      ),
    ]);
    expect(entries.map((e) => [e.title, e.reviewed])).toEqual([
      [pricing.title, true],
      [shipping.title, false],
    ]);
  });

  it('keeps each spec to its own log', () => {
    const other: SpecInput = { ...input(reviewed(improvementId(pricing))), name: 'billing' };
    const entries = improvementEntries([input(improveFinished('reported', [pricing])), other]);
    expect(entries).toEqual([
      { ...pricing, spec: 'checkout', id: improvementId(pricing), reviewed: false },
    ]);
  });
});
