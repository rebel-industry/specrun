import { describe, expect, it } from 'vitest';
import { SpecrunError } from '../errors.js';
import type { UsageSnapshot } from '../limits/usage.js';
import type { StoredUsage, UsageStore } from '../limits/usageStore.js';
import type { Account } from './accounts.js';
import {
  checkPinnedAccount,
  chooseSessionAccount,
  type SessionAccountDeps,
} from './sessionAccount.js';

const NOW = new Date('2026-11-27T10:00:00.000Z');
const HOUR = 3_600_000;
const LIMITS = { sessionMinLeft: 15, weeklyMinLeft: 5 };

const account = (name: string): Account => ({ name, token: { env: 'TOKEN' }, limits: LIMITS });
const WORK = account('work');
const PERSONAL = account('personal');

function reading(sessionLeft: number, weeklyLeft: number, at = NOW): UsageSnapshot {
  return {
    session: { leftPercent: sessionLeft, resetsAt: new Date(NOW.getTime() + 80 * 60_000) },
    weekly: { leftPercent: weeklyLeft, resetsAt: new Date(NOW.getTime() + 52 * HOUR) },
    source: 'probe',
    at,
    rejected: false,
  };
}

interface Fake {
  deps: SessionAccountDeps;
  probed: string[];
  recorded: string[];
  probeNotices: number;
}

function fake(
  probes: Readonly<Record<string, UsageSnapshot | null>>,
  stored: Readonly<Record<string, StoredUsage>> = {},
  failingTokens: readonly string[] = [],
): Fake {
  const result: Fake = { deps: undefined as never, probed: [], recorded: [], probeNotices: 0 };
  const store: UsageStore = {
    read: () => new Map(Object.entries(stored)),
    recordSnapshot: (name) => void result.recorded.push(name),
    recordBlock: () => undefined,
  };
  result.deps = {
    store,
    resolveEnv: (target) =>
      failingTokens.includes(target.name)
        ? Promise.reject(new SpecrunError('account-token', `account ${target.name}: no token`))
        : Promise.resolve({ ACCOUNT: target.name }),
    probe: (env) => {
      const name = env?.['ACCOUNT'] ?? '';
      result.probed.push(name);
      return Promise.resolve(probes[name] ?? null);
    },
    now: () => NOW,
    onProbe: () => void (result.probeNotices += 1),
  };
  return result;
}

describe('chooseSessionAccount', () => {
  it('starts on the priority account and probes nothing else', async () => {
    const f = fake({ work: reading(80, 60), personal: reading(80, 60) });
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.account).toEqual({ name: 'work', limits: LIMITS, env: { ACCOUNT: 'work' } });
    expect(chosen.skipped).toEqual([]);
    expect(f.probed).toEqual(['work']);
    expect(f.recorded).toEqual(['work']);
    expect(f.probeNotices).toBe(1);
  });

  it('passes over a weekly-low and a session-low account, saying why', async () => {
    const f = fake({ work: reading(80, 2), personal: reading(8, 60), team: reading(90, 90) });
    const chosen = await chooseSessionAccount([WORK, PERSONAL, account('team')], f.deps);

    expect(chosen.account.name).toBe('team');
    expect(chosen.skipped).toEqual([
      { name: 'work', why: 'week 2% left (resets in 2d 4h)' },
      { name: 'personal', why: '5h 8% left (resets in 1h 20m)' },
    ]);
    // Announced once, however many accounts are probed.
    expect(f.probeNotices).toBe(1);
    expect(f.probed).toEqual(['work', 'personal', 'team']);
  });

  it('trusts a stored weekly-low reading until the reset, without token or probe', async () => {
    const f = fake(
      { personal: reading(80, 60) },
      {
        work: { snapshot: reading(80, 2, new Date(NOW.getTime() - 5 * HOUR)), blockedUntil: null },
      },
      ['work'],
    );
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.account.name).toBe('personal');
    expect(f.probed).toEqual(['personal']);
  });

  it('passes over an account blocked by a limit hit', async () => {
    const until = new Date(NOW.getTime() + 40 * 60_000);
    const f = fake(
      { personal: reading(80, 60) },
      { work: { snapshot: null, blockedUntil: until } },
    );
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.skipped).toEqual([{ name: 'work', why: 'limit hit (resets in 40m)' }]);
    expect(f.probed).toEqual(['personal']);
  });

  it('uses a fresh stored reading without probing', async () => {
    const f = fake({}, { work: { snapshot: reading(80, 60), blockedUntil: null } });
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.account.name).toBe('work');
    expect(f.probed).toEqual([]);
    expect(f.probeNotices).toBe(0);
  });

  it('re-probes a stale reading that only had a low 5-hour window', async () => {
    const stale = reading(5, 60, new Date(NOW.getTime() - 3 * HOUR));
    const f = fake({ work: reading(80, 60) }, { work: { snapshot: stale, blockedUntil: null } });
    expect((await chooseSessionAccount([WORK, PERSONAL], f.deps)).account.name).toBe('work');
    expect(f.probed).toEqual(['work']);
  });

  it('starts without limit data when the probe fails, with a warning', async () => {
    const f = fake({ work: null });
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.account.name).toBe('work');
    expect(chosen.warnings).toEqual(['usage probe failed for work — starting without limit data']);
  });

  it('passes over an account whose token fails', async () => {
    const f = fake({ personal: reading(80, 60) }, {}, ['work']);
    const chosen = await chooseSessionAccount([WORK, PERSONAL], f.deps);

    expect(chosen.account.name).toBe('personal');
    expect(chosen.skipped).toEqual([{ name: 'work', why: 'token error: account work: no token' }]);
  });

  it('fails with every account and the way out when none can work', async () => {
    const f = fake({ work: reading(80, 2), personal: reading(4, 60) });
    await expect(chooseSessionAccount([WORK, PERSONAL], f.deps)).rejects.toMatchObject({
      code: 'account-none',
      summary: 'no account has capacity',
      details: [
        'work: week 2% left (resets in 2d 4h)',
        'personal: 5h 4% left (resets in 1h 20m)',
        'use --account <name> to start anyway',
      ],
    });
  });
});

describe('checkPinnedAccount', () => {
  it('starts on a low account with a warning', async () => {
    const f = fake({}, { work: { snapshot: reading(80, 2), blockedUntil: null } });
    const checked = await checkPinnedAccount(WORK, f.deps);

    expect(checked.account).toEqual({ name: 'work', limits: LIMITS, env: { ACCOUNT: 'work' } });
    expect(checked.warnings).toEqual(['account work: week 2% left (resets in 2d 4h)']);
  });

  it('starts quietly on an account with capacity', async () => {
    const f = fake({ work: reading(80, 60) });
    expect((await checkPinnedAccount(WORK, f.deps)).warnings).toEqual([]);
  });

  it('fails on a token error as before', async () => {
    const f = fake({}, {}, ['work']);
    await expect(checkPinnedAccount(WORK, f.deps)).rejects.toMatchObject({ code: 'account-token' });
  });
});
