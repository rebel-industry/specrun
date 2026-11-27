import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UsageSnapshot } from './usage.js';
import { createUsageStore, USAGE_STORE_FILE, type UsageStore } from './usageStore.js';

const NOW = new Date('2026-11-27T10:00:00.000Z');
const HOUR = 3_600_000;

let home: string;
let warnings: string[];
let now: Date;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'specrun-usage-'));
  warnings = [];
  now = NOW;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const store = (): UsageStore =>
  createUsageStore({
    homedir: () => home,
    now: () => now,
    onWarning: (message) => void warnings.push(message),
  });

function reading(weeklyLeft: number, at: Date): UsageSnapshot {
  return {
    session: { leftPercent: 70, resetsAt: new Date(at.getTime() + 2 * HOUR) },
    weekly: { leftPercent: weeklyLeft, resetsAt: null },
    source: 'probe',
    at,
    rejected: false,
  };
}

describe('usage store', () => {
  it('reads nothing when no command has written yet', () => {
    expect(store().read().size).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('keeps snapshots and blocks per account across stores', () => {
    store().recordSnapshot('work', reading(40, NOW));
    store().recordBlock('personal', new Date(NOW.getTime() + HOUR));

    const read = store().read();
    expect(read.get('work')).toEqual({ snapshot: reading(40, NOW), blockedUntil: null });
    expect(read.get('personal')).toEqual({
      snapshot: null,
      blockedUntil: new Date(NOW.getTime() + HOUR),
    });
  });

  it('never replaces a newer reading with an older one', () => {
    store().recordSnapshot('work', reading(40, NOW));
    store().recordSnapshot('work', reading(90, new Date(NOW.getTime() - HOUR)));
    expect(store().read().get('work')?.snapshot?.weekly?.leftPercent).toBe(40);
  });

  it('keeps the later of two blocks and drops expired ones on the next write', () => {
    const later = new Date(NOW.getTime() + 2 * HOUR);
    store().recordBlock('work', later);
    store().recordBlock('work', new Date(NOW.getTime() + HOUR));
    expect(store().read().get('work')?.blockedUntil).toEqual(later);

    now = new Date(later.getTime() + 1);
    store().recordSnapshot('work', reading(40, now));
    expect(store().read().get('work')?.blockedUntil).toBeNull();
  });

  it('ignores a broken file with one warning and replaces it on write', () => {
    mkdirSync(join(home, '.specrun'), { recursive: true });
    writeFileSync(join(home, USAGE_STORE_FILE), '{ not json');
    const broken = store();

    expect(broken.read().size).toBe(0);
    broken.recordSnapshot('work', reading(40, NOW));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^~\/\.specrun\/usage\.json: unreadable, ignored/);
    expect(JSON.parse(readFileSync(join(home, USAGE_STORE_FILE), 'utf8'))).toMatchObject({
      accounts: { work: { blockedUntil: null } },
    });
  });
});
