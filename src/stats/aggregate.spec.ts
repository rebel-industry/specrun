import { describe, expect, it } from 'vitest';
import { DEFAULT_SIZES } from '../config/configSchema.js';
import { EventSchema, type SpecrunEvent } from '../events/eventSchema.js';
import { IMPROVE_STATS, improveFinishedFields } from '../../test/fixtures/improve.js';
import { eventLine } from '../../test/fixtures/specRepo.js';
import {
  accountSummary,
  calibrate,
  groupStats,
  improveSummary,
  mergeSummary,
  percentile,
  planningSummary,
  verifySummary,
  type TaskSample,
} from './aggregate.js';

const sample = (over: Partial<TaskSample>): TaskSample => ({
  spec: 'demo',
  task: 'D-1',
  model: 'default',
  size: 'S',
  turns: 10,
  costUsd: 0.5,
  peakContext: 50_000,
  sessions: 1,
  verifyRounds: 1,
  deviations: 0,
  budgetExceeded: false,
  ...over,
});

describe('percentile', () => {
  it('uses nearest rank', () => {
    const values = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
    expect(percentile(values, 10)).toBe(1);
    expect(percentile(values, 50)).toBe(5);
    expect(percentile(values, 90)).toBe(9);
    expect(percentile(values, 100)).toBe(10);
    expect(percentile([], 50)).toBe(0);
  });
});

describe('groupStats', () => {
  const samples = [
    sample({ task: 'D-1', model: 'default', turns: 10 }),
    sample({ task: 'D-2', model: 'default', turns: 30, budgetExceeded: true }),
    sample({ task: 'D-3', model: 'strong', turns: 20, spec: 'other' }),
  ];

  it('groups by model with sums and percentiles', () => {
    const groups = groupStats(samples, 'model');
    expect(groups.map((g) => g.key)).toEqual(['default', 'strong']);
    expect(groups[0]).toMatchObject({ count: 2, budgetExceeded: 1 });
    expect(groups[0]?.turns).toEqual({ sum: 40, p50: 10, p90: 30 });
  });

  it('groups by task as spec/task and by spec', () => {
    expect(groupStats(samples, 'task').map((g) => g.key)).toEqual([
      'demo/D-1',
      'demo/D-2',
      'other/D-3',
    ]);
    expect(groupStats(samples, 'spec').map((g) => [g.key, g.count])).toEqual([
      ['demo', 2],
      ['other', 1],
    ]);
  });

  it('groups by size smallest first', () => {
    const sizes = ['L', 'XS', 'M'].map((size) => sample({ task: `A-${size}`, size }));
    expect(groupStats(sizes, 'size').map((g) => g.key)).toEqual(['XS', 'M', 'L']);
  });
});

describe('calibrate', () => {
  it('suggests nothing below three samples and p10–p90 / p90 from three', () => {
    const samples = [
      ...[10, 20, 30].map((turns, i) => sample({ task: `A-${i}`, turns, costUsd: i + 1 })),
      sample({ task: 'B-1', size: 'M' }),
      sample({ task: 'B-2', size: 'M' }),
    ];
    expect(calibrate(samples, DEFAULT_SIZES)).toEqual([
      {
        model: 'default',
        size: 'S',
        n: 3,
        current: DEFAULT_SIZES.S,
        suggestion: { turns: [10, 30], usd: 3 },
      },
      { model: 'default', size: 'M', n: 2, current: DEFAULT_SIZES.M, suggestion: null },
    ]);
  });

  it('lists sizes smallest first', () => {
    const sizes = ['XL', 'L', 'S', 'XS', 'M'].map((size) => sample({ task: `A-${size}`, size }));
    expect(calibrate(sizes, DEFAULT_SIZES).map((row) => row.size)).toEqual([
      'XS',
      'S',
      'M',
      'L',
      'XL',
    ]);
  });
  it('keeps compactAt out of the current size of an XL row', () => {
    const [row] = calibrate([sample({ size: 'XL' })], DEFAULT_SIZES);
    expect(row?.current).toEqual({ turns: DEFAULT_SIZES.XL.turns, usd: DEFAULT_SIZES.XL.usd });
    expect(row?.current && 'compactAt' in row.current).toBe(false);
  });
});

describe('planningSummary', () => {
  const metrics = (over: Record<string, number>) => ({
    turns: 1,
    inputTokens: 10,
    outputTokens: 5,
    cacheRead: 100,
    cacheWrite: 1,
    peakContext: 1000,
    models: ['m'],
    subagents: { files: 1, turns: 1, inputTokens: 1, outputTokens: 2, cacheRead: 3, cacheWrite: 4 },
    ...over,
  });
  const event = (sessionId: string, m: ReturnType<typeof metrics> | null): SpecrunEvent =>
    ({
      v: 1,
      at: '2026-01-01T09:00:00.000Z',
      runId: 'r1',
      t: 'plan.session',
      sessionId,
      resumed: false,
      exitCode: 0,
      metrics: m,
    }) as SpecrunEvent;

  it('counts one session id once, with its later event', () => {
    const s = planningSummary([
      event('a', metrics({ turns: 2 })),
      event('a', metrics({ turns: 7 })),
    ]);
    expect(s).toMatchObject({ sessions: 1, turns: 7 });
  });

  it('sums sessions and takes the max peak context', () => {
    const s = planningSummary([
      event('a', metrics({ peakContext: 500 })),
      event('b', metrics({ peakContext: 900 })),
    ]);
    expect(s).toEqual({
      sessions: 2,
      turns: 2,
      inputTokens: 20,
      outputTokens: 10,
      cacheRead: 200,
      cacheWrite: 2,
      peakContext: 900,
      subagentTokens: 20,
    });
  });

  it('skips null metrics and returns null without events', () => {
    expect(planningSummary([event('a', null)])).toBeNull();
    expect(planningSummary([])).toBeNull();
  });
});

describe('improveSummary', () => {
  const event = (fields: Record<string, unknown>): SpecrunEvent =>
    EventSchema.parse(JSON.parse(eventLine(fields)));

  it('counts every improve session with stats, failed ones included', () => {
    const s = improveSummary([
      event(improveFinishedFields('reported', [], IMPROVE_STATS)),
      event(
        improveFinishedFields('failed', [], {
          ...IMPROVE_STATS,
          turns: 3,
          peakContext: 120_000,
          inputTokens: 100,
          outputTokens: 900,
          cacheRead: 18_000,
          cacheWrite: 1_000,
          costUsd: 0.6,
        }),
      ),
    ]);
    expect(s).toEqual({
      sessions: 2,
      turns: 27,
      inputTokens: 1_100,
      outputTokens: 5_900,
      cacheRead: 188_000,
      cacheWrite: 5_000,
      peakContext: 120_000,
      costUsd: 3,
    });
  });

  it('is null without an improve session with stats', () => {
    expect(improveSummary([])).toBeNull();
    expect(improveSummary([event(improveFinishedFields('reported', []))])).toBeNull();
  });
});

describe('improveSummary from session events', () => {
  const event = (fields: Record<string, unknown>): SpecrunEvent =>
    EventSchema.parse(JSON.parse(eventLine(fields)));
  const sessionFinished = (
    kind: 'improve' | 'merge',
    sessionId: string | null,
    segment: number,
    runId = 'r1',
  ): SpecrunEvent =>
    event({
      t: 'session.finished',
      runId,
      scope: { kind },
      sessionId,
      segment,
      outcome: 'completed',
      turns: 10,
      peakContext: segment === 0 ? 50_000 : 70_000,
      inputTokens: 100,
      outputTokens: 200,
      cacheRead: 300,
      cacheWrite: 400,
      costUsd: 1,
      durationMs: 1000,
    });

  it('gives the same totals for a new log as for the legacy one', () => {
    const s = improveSummary([
      sessionFinished('improve', 's-improve', 0),
      sessionFinished('improve', 's-improve', 1),
      event({ ...improveFinishedFields('reported', []), sessionId: 's-improve' }),
    ]);
    expect(s).toEqual({
      sessions: 1,
      turns: 20,
      inputTokens: 200,
      outputTokens: 400,
      cacheRead: 600,
      cacheWrite: 800,
      peakContext: 70_000,
      costUsd: 2,
    });
  });

  it('counts a session of a mixed log once and an anonymous segment as one', () => {
    const s = improveSummary([
      sessionFinished('improve', 's-improve', 0),
      sessionFinished('improve', null, 0),
      sessionFinished('merge', 's-merge', 0),
      event(improveFinishedFields('reported', [], IMPROVE_STATS)),
      event({ ...improveFinishedFields('failed', [], IMPROVE_STATS), sessionId: 's-old' }),
    ]);
    expect(s?.sessions).toBe(3);
    expect(s?.turns).toBe(10 + 10 + 24);
  });
});

describe('mergeSummary', () => {
  const finished = (sessionId: string, segment: number, runId = 'r1'): SpecrunEvent =>
    EventSchema.parse(
      JSON.parse(
        eventLine({
          t: 'session.finished',
          runId,
          scope: { kind: 'merge' },
          sessionId,
          segment,
          outcome: 'completed',
          turns: 5,
          peakContext: 40_000,
          inputTokens: 10,
          outputTokens: 20,
          cacheRead: 30,
          cacheWrite: 40,
          costUsd: 0.5,
          durationMs: 1000,
        }),
      ),
    );

  it('counts a merge session copied into several logs once', () => {
    const log = [finished('s-merge', 0), finished('s-merge', 1)];
    const s = mergeSummary([log, log]);
    expect(s).toEqual({
      sessions: 1,
      turns: 10,
      inputTokens: 20,
      outputTokens: 40,
      cacheRead: 60,
      cacheWrite: 80,
      peakContext: 40_000,
      costUsd: 1,
    });
    expect(mergeSummary([log, [finished('s-merge', 0, 'r2')]])?.sessions).toBe(2);
  });

  it('is null without merge sessions', () => {
    expect(mergeSummary([[], []])).toBeNull();
  });
});

describe('verifySummary', () => {
  const base = { v: 1, at: '2026-01-01T09:00:00.000Z', runId: 'r1' };
  const round = (ok: boolean, steps: [string, boolean, number][]): SpecrunEvent =>
    ({
      ...base,
      t: 'verify.finished',
      task: 'D-1',
      round: 0,
      ok,
      durationMs: steps.reduce((sum, [, , ms]) => sum + ms, 0),
      steps: steps.map(([name, stepOk, durationMs]) => ({ name, ok: stepOk, durationMs })),
      log: 'verify.log',
    }) as SpecrunEvent;
  const session = (durationMs: number): SpecrunEvent =>
    ({
      ...base,
      t: 'session.finished',
      scope: { kind: 'task', task: 'D-1' },
      sessionId: 's1',
      segment: 0,
      outcome: 'completed',
      turns: 1,
      peakContext: 1,
      inputTokens: 1,
      outputTokens: 1,
      cacheRead: 1,
      cacheWrite: 1,
      costUsd: 0,
      durationMs,
    }) as SpecrunEvent;

  it('times rounds and steps, counting failures and steps a failure skipped', () => {
    const s = verifySummary([
      session(9000),
      round(false, [['typecheck', false, 1000]]),
      round(true, [
        ['typecheck', true, 3000],
        ['test', true, 5000],
      ]),
    ]);
    expect(s).toEqual({
      runs: 2,
      failed: 1,
      sumMs: 9000,
      p50Ms: 1000,
      p90Ms: 8000,
      maxMs: 8000,
      sessionMs: 9000,
      steps: [
        {
          name: 'typecheck',
          runs: 2,
          failed: 1,
          sumMs: 4000,
          p50Ms: 1000,
          p90Ms: 3000,
          maxMs: 3000,
          flaky: 0,
        },
        {
          name: 'test',
          runs: 1,
          failed: 0,
          sumMs: 5000,
          p50Ms: 5000,
          p90Ms: 5000,
          maxMs: 5000,
          flaky: 0,
        },
      ],
    });
  });

  it('counts only steps that were ok on rerun as flaky', () => {
    const flaky = round(true, [['test', true, 2000]]);
    const rerun = {
      ...flaky,
      steps: [{ name: 'test', ok: true, durationMs: 2000, rerun: true as const }],
    } as SpecrunEvent;
    const redTwice = {
      ...round(false, [['test', false, 2000]]),
      steps: [{ name: 'test', ok: false, durationMs: 2000, rerun: true as const }],
    } as SpecrunEvent;
    const s = verifySummary([redTwice, rerun, flaky]);
    expect(s?.steps[0]).toMatchObject({ name: 'test', runs: 3, failed: 1, flaky: 1 });
  });

  it('returns null without verify rounds', () => {
    expect(verifySummary([session(1000)])).toBeNull();
  });

  it('counts only task sessions in sessionMs (DSD-8)', () => {
    const improve = { ...session(4000), scope: { kind: 'improve' } } as SpecrunEvent;
    const merge = { ...session(2000), scope: { kind: 'merge' } } as SpecrunEvent;
    const s = verifySummary([session(9000), improve, merge, round(true, [['test', true, 500]])]);
    expect(s?.sessionMs).toBe(9000);
  });
});

describe('accountSummary', () => {
  const finished = (account: string | undefined, turns: number, costUsd: number): SpecrunEvent =>
    ({
      v: 1,
      at: '2026-01-01T09:00:00.000Z',
      runId: 'r1',
      t: 'session.finished',
      scope: { kind: 'task', task: 'D-1' },
      sessionId: 's1',
      segment: 0,
      outcome: 'completed',
      turns,
      peakContext: 1,
      inputTokens: 1,
      outputTokens: 1,
      cacheRead: 1,
      cacheWrite: 1,
      costUsd,
      durationMs: 1,
      ...(account === undefined ? {} : { account }),
    }) as SpecrunEvent;

  it('sums per account in order of first appearance', () => {
    expect(
      accountSummary([
        finished('lorem', 2, 0.5),
        finished('ipsum', 3, 1),
        finished('lorem', 4, 0.25),
      ]),
    ).toEqual([
      { account: 'lorem', segments: 2, turns: 6, costUsd: 0.75 },
      { account: 'ipsum', segments: 1, turns: 3, costUsd: 1 },
    ]);
  });

  it('counts events without account as default', () => {
    expect(accountSummary([finished(undefined, 2, 0.5), finished('default', 1, 0.5)])).toEqual([
      { account: 'default', segments: 2, turns: 3, costUsd: 1 },
    ]);
  });

  it('is empty without session.finished', () => {
    expect(accountSummary([])).toEqual([]);
  });

  it('skips improve and merge sessions (DSD-8)', () => {
    const improve = { ...finished('ipsum', 30, 2), scope: { kind: 'improve' } } as SpecrunEvent;
    const merge = { ...finished('ipsum', 10, 1), scope: { kind: 'merge' } } as SpecrunEvent;
    expect(accountSummary([finished('lorem', 2, 0.5), improve, merge])).toEqual([
      { account: 'lorem', segments: 1, turns: 2, costUsd: 0.5 },
    ]);
  });
});
