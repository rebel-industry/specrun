import { beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import type { NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { NO_USAGE_STORE, type UsageStore } from '../limits/usageStore.js';
import { createAccountPool, type AccountPoolDeps, type RunAccount } from './accountPool.js';
import { nullReporter } from './reporter.js';
import { createStopRequest, type StopControl } from './stopRequest.js';

const START = new Date('2026-11-09T10:00:00.000Z');
const HOUR = 3_600_000;
const LIMITS = { sessionMinLeft: 10, weeklyMinLeft: 5 };

let clock: FakeClock;
let events: NewEvent[];
let stop: StopControl;
let controller: AbortController;

function snapshot(sessionLeft: number, weeklyLeft = 80): UsageSnapshot {
  const resetsAt = new Date(clock.now().getTime() + HOUR);
  return {
    session: { leftPercent: sessionLeft, resetsAt },
    weekly: { leftPercent: weeklyLeft, resetsAt: new Date(resetsAt.getTime() + 24 * HOUR) },
    source: 'probe',
    at: clock.now(),
    rejected: false,
  };
}

/** Probes return the queued snapshots in order, then null. */
function account(name: string, probes: (() => UsageSnapshot)[] = []): RunAccount {
  const queue = [...probes];
  return {
    name,
    limits: LIMITS,
    env: null,
    probe: () => Promise.resolve(queue.shift()?.() ?? null),
  };
}

function pool(
  accounts: AccountPoolDeps['accounts'],
  overrides: Partial<AccountPoolDeps> = {},
): ReturnType<typeof createAccountPool> {
  return createAccountPool({
    accounts,
    burn: false,
    clock,
    usageStore: NO_USAGE_STORE,
    reporter: nullReporter,
    stop,
    signal: controller.signal,
    append: (event) => {
      events.push(event);
      return event as SpecrunEvent;
    },
    ...overrides,
  });
}

const types = (): string[] => events.map((event) => event.t);

beforeEach(() => {
  clock = createFakeClock(START);
  events = [];
  stop = createStopRequest();
  controller = new AbortController();
});

describe('pauseCheck', () => {
  it('goes on an account with enough usage left', async () => {
    const main = account('work', [() => snapshot(60)]);

    const result = await pool([main]).pauseCheck('IM-1', null);

    expect(result).toBe(main);
    expect(types()).toEqual(['usage.snapshot']);
  });

  it('waits out a low session, then goes', async () => {
    const main = account('work', [() => snapshot(3), () => snapshot(90)]);

    const result = await pool([main]).pauseCheck('IM-1', null);

    expect(result).toBe(main);
    expect(types()).toEqual(['usage.snapshot', 'limit.wait', 'usage.snapshot']);
    expect(events[1]).toMatchObject({ task: 'IM-1', account: 'work', reason: 'session-low' });
    expect(clock.now().getTime()).toBeGreaterThan(START.getTime() + HOUR);
  });

  it('stops when every account is weekly-low', async () => {
    const accounts: AccountPoolDeps['accounts'] = [
      account('work', [() => snapshot(60, 2)]),
      account('personal', [() => snapshot(60, 1)]),
    ];

    expect(await pool(accounts).pauseCheck('IM-1', null)).toBe('stop');
    expect(types()).not.toContain('limit.wait');
  });

  it('ends a wait on a stop request', async () => {
    const main = account('work', [() => snapshot(3)]);
    const reporter = { ...nullReporter, waiting: () => stop.request() };

    const result = await pool([main], { reporter }).pauseCheck('IM-1', null);

    expect(result).toBe('stopped');
    expect(types()).toEqual(['usage.snapshot', 'limit.wait']);
  });

  it('rejects a wait on an abort', async () => {
    const main = account('work', [() => snapshot(3)]);
    const reporter = { ...nullReporter, waiting: () => controller.abort() };

    await expect(pool([main], { reporter }).pauseCheck('IM-1', null)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('logs a wait without a task for a null task', async () => {
    const main = account('work', [() => snapshot(3), () => snapshot(90)]);

    await pool([main]).pauseCheck(null, null);

    const wait = events.find((event) => event.t === 'limit.wait');
    expect(wait).toBeDefined();
    expect(wait).not.toHaveProperty('task');
  });
});

describe('limitHit', () => {
  it('blocks the account and switches to the next one with burn', async () => {
    const work = account('work', [() => snapshot(60)]);
    const personal = account('personal', [() => snapshot(70)]);
    const blocked: string[] = [];
    const store: UsageStore = { ...NO_USAGE_STORE, recordBlock: (name) => blocked.push(name) };
    const subject = pool([work, personal], { burn: true, usageStore: store });
    const first = await subject.pauseCheck('IM-1', null);
    expect(first).toBe(work);
    subject.switchTo('IM-1', work);

    expect(await subject.limitHit('IM-1', 'work', null)).toBe('resume');
    expect(blocked).toEqual(['work']);
    expect(types()).not.toContain('limit.wait');

    const next = await subject.pauseCheck('IM-1', 'work');
    expect(next).toBe(personal);
    subject.switchTo('IM-1', personal);
    expect(events.at(-1)).toEqual({
      t: 'account.switched',
      task: 'IM-1',
      from: 'work',
      to: 'personal',
      reason: 'limit-hit',
    });
  });

  it('waits for the blocked account without burn', async () => {
    const work = account('work', [() => snapshot(60)]);
    const personal = account('personal', [() => snapshot(70)]);
    const subject = pool([work, personal]);
    await subject.pauseCheck('IM-1', null);

    expect(await subject.limitHit('IM-1', 'work', new Date(START.getTime() + HOUR))).toBe('resume');
    expect(events.at(-1)).toMatchObject({ t: 'limit.wait', account: 'work', reason: 'limit-hit' });
  });
});

describe('switchTo', () => {
  it('appends no switch for a null task', async () => {
    const work = account('work');
    const personal = account('personal');
    const subject = pool([work, personal]);

    subject.switchTo(null, personal);
    subject.switchTo('IM-1', personal);

    expect(events).toEqual([]);
  });
});

describe('recordSnapshot', () => {
  it('records a snapshot seen in a segment', () => {
    const subject = pool([account('work')]);

    subject.recordSnapshot('work', snapshot(42));

    expect(events).toEqual([expect.objectContaining({ t: 'usage.snapshot', sessionLeft: 42 })]);
  });
});
