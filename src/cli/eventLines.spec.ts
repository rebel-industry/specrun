import { describe, expect, it } from 'vitest';
import type { SpecrunEvent } from '../events/eventSchema.js';
import { createEventFormatter } from './eventLines.js';

const base = { v: 1, at: '2026-01-01T10:00:00.000Z', runId: 'r' } as const;
const asEvent = (event: object): SpecrunEvent => ({ ...base, ...event }) as SpecrunEvent;
const text = (event: SpecrunEvent): string | undefined =>
  createEventFormatter()
    .event(event)
    ?.map((segment) => segment.text)
    .join('');

const started = {
  t: 'session.started',
  scope: { kind: 'task', task: 'LO-1' },
  sessionId: null,
  segment: 0,
  attempt: 1,
  model: 'opus',
  reason: 'start',
  prompt: { protocol: 1, spec: 1, brief: 1, deps: 0 },
};
const wait = { t: 'limit.wait', task: 'LO-1', reason: 'limit-hit', until: '2026-01-01T12:00:00Z' };
const usage = {
  t: 'usage.snapshot',
  sessionLeft: 90,
  sessionResetsAt: null,
  weeklyLeft: 63,
  weeklyResetsAt: null,
  source: 'probe',
};

describe('eventLines accounts', () => {
  it('labels lines of a non-default account', () => {
    expect(text(asEvent({ ...started, account: 'ipsum' }))).toBe('▶ LO-1 (start, opus) on ipsum');
    expect(text(asEvent({ ...wait, account: 'ipsum' }))).toMatch(/^⏳ ipsum waiting until /);
    expect(text(asEvent({ ...usage, account: 'ipsum' }))).toBe(
      'usage ipsum: session 90 % left · weekly 63 % left',
    );
  });

  it('prints a switch in yellow', () => {
    const segments = createEventFormatter().event(
      asEvent({
        t: 'account.switched',
        task: 'LO-1',
        from: 'default',
        to: 'ipsum',
        reason: 'limit-hit',
      }),
    );
    expect(segments).toEqual([
      { text: '⇄ LO-1 account default → ipsum (limit-hit)', tone: 'yellow' },
    ]);
  });

  it('renders events without an account or on default as before', () => {
    expect(text(asEvent(started))).toBe('▶ LO-1 (start, opus)');
    expect(text(asEvent({ ...started, account: 'default' }))).toBe('▶ LO-1 (start, opus)');
    expect(text(asEvent({ ...wait, account: 'default' }))).toMatch(/^⏳ waiting until /);
    expect(text(asEvent(wait))).toMatch(/^⏳ waiting until /);
    expect(text(asEvent({ ...usage, account: 'default' }))).toBe(
      'usage: session 90 % left · weekly 63 % left',
    );
    expect(text(asEvent(usage))).toBe('usage: session 90 % left · weekly 63 % left');
  });
});

describe('eventLines improve', () => {
  const item = (strength: string): object => ({ title: 'x', strength });
  const finished = (over: object): SpecrunEvent =>
    asEvent({
      t: 'improve.finished',
      outcome: 'reported',
      sessionId: 's',
      model: 'opus',
      improvements: [],
      stats: null,
      ...over,
    });
  const stats = {
    turns: 10,
    peakContext: 1,
    inputTokens: 1,
    outputTokens: 1,
    cacheRead: 1,
    cacheWrite: 1,
    costUsd: 0.84,
    durationMs: 1,
  };

  it('announces the improve phase', () => {
    const segments = createEventFormatter().phase({
      kind: 'improve',
      specs: ['008-team-calendar'],
      deviations: 3,
    });
    expect(segments?.map((s) => s.text).join('')).toBe(
      'improve · exploring the code of 008-team-calendar (3 deviations)',
    );
  });

  it('summarizes findings with the cost, leaving zero parts out', () => {
    const improvements = [
      item('strong'),
      item('strong'),
      item('worth-exploring'),
      item('speculative'),
    ];
    expect(text(finished({ improvements, stats }))).toBe(
      '✔ improve: 4 findings (2 strong, 1 worth exploring, 1 speculative) · $0.84',
    );
    expect(text(finished({ improvements: [item('strong')], stats }))).toBe(
      '✔ improve: 1 finding (1 strong) · $0.84',
    );
  });

  it('prints findings of a run --all event without the cost', () => {
    expect(text(finished({ improvements: [item('speculative')] }))).toBe(
      '✔ improve 1 finding (1 speculative)',
    );
    expect(text(finished({}))).toBeUndefined();
  });

  it('prints no findings, failure and stop', () => {
    expect(text(finished({ stats }))).toBe('improve: no findings');
    const failed = createEventFormatter().event(
      finished({ outcome: 'failed', error: 'max turns', stats }),
    );
    expect(failed).toEqual([{ text: 'improve failed: max turns', tone: 'yellow' }]);
    expect(text(finished({ outcome: 'stopped', stats }))).toBe('improve stopped');
  });
});

describe('eventLines session scopes (DSD-8)', () => {
  const ended = (scope: object, turns: number, costUsd: number, extra: object = {}): SpecrunEvent =>
    asEvent({
      t: 'session.finished',
      scope,
      sessionId: 's1',
      segment: 0,
      outcome: 'completed',
      turns,
      peakContext: 50_000,
      inputTokens: 1,
      outputTokens: 1,
      cacheRead: 1,
      cacheWrite: 1,
      costUsd,
      durationMs: 1_000,
      ...extra,
    });

  it('names improve and merge sessions on start', () => {
    expect(text(asEvent({ ...started, scope: { kind: 'improve' }, reason: 'start' }))).toBe(
      '▶ improve (start, opus)',
    );
    expect(text(asEvent({ ...started, scope: { kind: 'merge' }, account: 'ipsum' }))).toBe(
      '▶ merge (start, opus) on ipsum',
    );
  });

  it('names task, improve and merge sessions on end', () => {
    expect(text(ended({ kind: 'task', task: 'LO-1' }, 1, 0.1))).toBe(
      '■ LO-1 session ended (completed)',
    );
    expect(text(ended({ kind: 'improve' }, 1, 0.1))).toBe('■ improve session ended (completed)');
    expect(text(ended({ kind: 'merge' }, 1, 0.1, { outcome: 'error', error: 'overloaded' }))).toBe(
      '■ merge session ended (error: overloaded)',
    );
  });

  it('leaves improve and merge sessions out of the task tallies', () => {
    const formatter = createEventFormatter();
    formatter.event(ended({ kind: 'task', task: 'LO-1' }, 7, 0.25));
    formatter.event(ended({ kind: 'improve' }, 40, 3));
    formatter.event(ended({ kind: 'merge' }, 20, 2));
    const line = formatter
      .event(
        asEvent({
          t: 'task.committed',
          task: 'LO-1',
          commit: 'abcdef1234',
          filesChanged: 1,
          insertions: 1,
          deletions: 0,
        }),
      )
      ?.map((segment) => segment.text)
      .join('');
    expect(line).toBe('✔ LO-1 committed abcdef1 · 7 turns · peak 50k · $0.25');
  });
});
