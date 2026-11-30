import { describe, expect, it } from 'vitest';
import { HistorySchema, type History } from '../archive/history.js';
import { lastMerged, mergedSpecs, offerDue, specsUntilOffer } from './mergedSpecs.js';

function history(spec: string, archivedAt: string, extra: Record<string, unknown> = {}): History {
  const sample = {
    spec,
    task: 'X-1',
    model: 'strong',
    size: 'M',
    turns: 10,
    costUsd: 1,
    peakContext: 1000,
    sessions: 1,
    verifyRounds: 1,
    deviations: 0,
    budgetExceeded: false,
  };
  return HistorySchema.parse({
    version: 1,
    spec,
    title: spec,
    archivedAt,
    commit: 'abc1234',
    samples: [sample],
    deviations: [],
    ...extra,
  });
}

describe('mergedSpecs', () => {
  it('skips shelved specs and archives without samples, newest first', () => {
    const shelved = {
      outcome: {
        kind: 'shelved',
        shelvedAt: '2026-01-01T00:00:00.000Z',
        reason: 'later',
        branch: 'specrun/s',
        remote: null,
        tip: 'abc',
      },
    };
    const result = mergedSpecs([
      history('001-a', '2026-01-01T00:00:00.000Z'),
      history('002-shelved', '2026-01-02T00:00:00.000Z', shelved),
      history('003-empty', '2026-01-03T00:00:00.000Z', { samples: [] }),
      history('004-b', '2026-01-04T00:00:00.000Z'),
    ]);
    expect(result.map((h) => h.spec)).toEqual(['004-b', '001-a']);
  });

  it('takes the last n', () => {
    const all = [
      history('001-a', '2026-01-01T00:00:00.000Z'),
      history('002-b', '2026-01-02T00:00:00.000Z'),
      history('003-c', '2026-01-03T00:00:00.000Z'),
    ];
    expect(lastMerged(all, 2).map((h) => h.spec)).toEqual(['003-c', '002-b']);
  });
});

describe('offerDue', () => {
  it.each([
    [9, 1, true],
    [9, 3, true],
    [10, 1, false],
    [19, 2, true],
    [8, 22, true],
    [10, 0, false],
  ])('after %i with %i added is %s', (after, added, expected) => {
    // The arguments read as "before → after": 9→10 is after 10, added 1.
    expect(offerDue({ after: after + added, added, every: 10 })).toBe(expected);
  });
});

describe('specsUntilOffer', () => {
  it.each([
    [0, 10],
    [7, 3],
    [10, 10],
  ])('at %i of 10 is %i', (count, expected) => {
    expect(specsUntilOffer(count, 10)).toBe(expected);
  });
});
