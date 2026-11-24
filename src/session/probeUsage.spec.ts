import { describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { createFakeQuery } from '../../test/fakes/fakeQuery.js';
import { rateLimitEvent } from '../../test/fixtures/sdkMessages.js';
import { systemClock, type Clock } from '../limits/clock.js';
import { PING_MODEL, PING_PROMPT, probeUsage } from './probeUsage.js';

const NO_LIMITS = { rate_limits_available: false, rate_limits: null };
const FIVE_HOUR = { utilization: 0.38, resetsAt: 1_795_567_200 };
const SEVEN_DAY = { utilization: 0.33, resetsAt: 1_795_982_400 };

const USAGE = {
  rate_limits: {
    five_hour: { utilization: 25, resets_at: '2026-11-09T05:00:00Z' },
    seven_day: { utilization: 60, resets_at: '2026-11-12T00:00:00Z' },
  },
};

describe('probeUsage', () => {
  it('asks for usage after the control handshake and closes the query', async () => {
    const fake = createFakeQuery([[{ control: 'hang' }]], { usage: USAGE });
    // A real timer that is cancelled once the probe answered.
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock });

    expect(snapshot).toMatchObject({
      source: 'probe',
      session: { leftPercent: 75, resetsAt: new Date('2026-11-09T05:00:00Z') },
      weekly: { leftPercent: 40 },
    });
    expect(fake.usageCalls).toBe(1);
    expect(fake.closed).toBe(1);
    const call = fake.calls[0];
    expect(typeof call?.prompt).not.toBe('string');
    expect(call?.options).toMatchObject({ cwd: '/work', tools: [] });
    expect(call?.options && 'env' in call.options).toBe(false);
  });

  it('passes the given env to query()', async () => {
    const fake = createFakeQuery([[{ control: 'hang' }]], { usage: USAGE });
    const env = { CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token' };
    await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock, env });
    expect(fake.calls[0]?.options.env).toEqual(env);
  });

  it('returns null without pinging when the SDK does not answer in time', async () => {
    const fake = createFakeQuery([[{ control: 'hang' }]], { usage: USAGE, init: 'hang' });
    const clock = createFakeClock(new Date('2026-11-09T00:00:00Z'));
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock });

    expect(snapshot).toBeNull();
    expect(clock.sleeps).toEqual([15_000]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.closed).toBe(1);
  });

  it('pings the model when the probe has no rate limits (token without profile scope)', async () => {
    const fake = createFakeQuery(
      [[{ control: 'hang' }], [rateLimitEvent({ fiveHour: FIVE_HOUR, sevenDay: SEVEN_DAY })]],
      { usage: NO_LIMITS },
    );
    const env = { CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token' };
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock, env });

    expect(snapshot).toMatchObject({
      source: 'event',
      session: { leftPercent: 62, resetsAt: new Date(FIVE_HOUR.resetsAt * 1000) },
      weekly: { leftPercent: 67 },
    });
    const ping = fake.calls[1];
    expect(ping?.prompt).toBe(PING_PROMPT);
    expect(ping?.options).toMatchObject({
      cwd: '/work',
      tools: [],
      model: PING_MODEL,
      maxTurns: 1,
      env,
    });
    expect(fake.closed).toBe(2);
  });

  it('keeps the snapshot of a rejected ping although the SDK throws afterwards', async () => {
    const fake = createFakeQuery(
      [
        [{ control: 'hang' }],
        [
          rateLimitEvent({ status: 'rejected', fiveHour: { ...FIVE_HOUR, utilization: 1 } }),
          { control: 'throw', error: new Error('limit reached') },
        ],
      ],
      { usage: NO_LIMITS },
    );
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock });
    expect(snapshot).toMatchObject({ session: { leftPercent: 0 }, rejected: true });
  });

  it('pings the model when the probe call fails', async () => {
    const fake = createFakeQuery(
      [[{ control: 'hang' }], [rateLimitEvent({ fiveHour: FIVE_HOUR })]],
      { usage: new Error('unsupported') },
    );
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock });
    expect(snapshot).toMatchObject({ session: { leftPercent: 62 }, weekly: null });
  });

  it('returns null when the ping brings no rate limit event', async () => {
    const fake = createFakeQuery([[{ control: 'hang' }], []], { usage: NO_LIMITS });
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock });
    expect(snapshot).toBeNull();
    expect(fake.calls).toHaveLength(2);
  });

  it('returns null when the ping fails before any event', async () => {
    const fake = createFakeQuery(
      [[{ control: 'hang' }], [{ control: 'throw', error: new Error('no subscription') }]],
      { usage: {} },
    );
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock: systemClock });
    expect(snapshot).toBeNull();
  });

  it('gives the ping its own timeout and closes it', async () => {
    const fake = createFakeQuery([[{ control: 'hang' }], [{ control: 'hang' }]], {
      usage: NO_LIMITS,
    });
    // The free probe answers before its timer; the ping's timer fires at once.
    const fakeClock = createFakeClock(new Date('2026-11-09T00:00:00Z'));
    const sleeps: number[] = [];
    const clock: Clock = {
      now: () => fakeClock.now(),
      sleep: (ms, signal) => {
        sleeps.push(ms);
        return sleeps.length === 1 ? systemClock.sleep(ms, signal) : fakeClock.sleep(ms, signal);
      },
    };
    const snapshot = await probeUsage({ query: fake.query, cwd: '/work', clock });

    expect(snapshot).toBeNull();
    expect(sleeps).toEqual([15_000, 15_000]);
    expect(fake.calls).toHaveLength(2);
    expect(fake.closed).toBe(2);
  });
});
