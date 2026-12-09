import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Clock } from '../limits/clock.js';
import type { Lock } from '../runner/lock.js';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import {
  acquireVerifyLock,
  createVerifyLock,
  holdVerifyLock,
  VERIFY_LOCK_MAX_WAIT_MS,
  VERIFY_LOCK_POLL_MS,
  verifyLockFile,
} from './verifyLock.js';

let dir: string;
let file: string;
let clock: FakeClock;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  file = verifyLockFile(dir);
  clock = createFakeClock(new Date('2026-11-30T09:00:00Z'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const holderPid = (): string => readFileSync(file, 'utf8').trim();

function writeHolder(content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Runs `onSleep` before each sleep of the fake clock (1-based call number). */
function hookedClock(onSleep: (call: number) => void): Clock {
  let calls = 0;
  return {
    now: () => clock.now(),
    sleep: (ms, signal) => {
      calls += 1;
      onSleep(calls);
      return clock.sleep(ms, signal);
    },
  };
}

describe('acquireVerifyLock', () => {
  it('takes a free lock under the home folder and removes it on release', async () => {
    const waits: number[] = [];
    const lock = await acquireVerifyLock({
      file,
      pid: 4101,
      isAlive: () => true,
      clock,
      onWait: (pid) => waits.push(pid),
    });
    expect(file).toBe(join(dir, '.specrun', 'locks', 'verify.lock'));
    expect(holderPid()).toBe('4101');
    expect(waits).toEqual([]);
    expect(clock.sleeps).toEqual([]);
    lock.release();
    expect(existsSync(file)).toBe(false);
  });

  it('waits for a live holder, reports it once and takes the lock after its release', async () => {
    const verifyLock = createVerifyLock({ file, pid: 4101, isAlive: () => true, clock });
    const other = await verifyLock.acquire({});
    const waiting = createVerifyLock({
      file,
      pid: 4102,
      isAlive: () => true,
      clock: hookedClock((call) => {
        if (call === 3) other.release();
      }),
    });
    const waits: number[] = [];
    const lock = await waiting.acquire({ onWait: (pid) => waits.push(pid) });
    expect(waits).toEqual([4101]);
    expect(clock.sleeps).toEqual([VERIFY_LOCK_POLL_MS, VERIFY_LOCK_POLL_MS, VERIFY_LOCK_POLL_MS]);
    expect(holderPid()).toBe('4102');
    lock.release();
    expect(existsSync(file)).toBe(false);
  });

  it('takes over the lock of a dead pid', async () => {
    writeHolder('4101\n');
    const lock = await acquireVerifyLock({ file, pid: 4102, isAlive: () => false, clock });
    expect(holderPid()).toBe('4102');
    expect(clock.sleeps).toEqual([]);
    lock.release();
    expect(existsSync(file)).toBe(false);
  });

  it('takes over an unreadable lock', async () => {
    writeHolder('not a pid');
    const lock = await acquireVerifyLock({ file, pid: 4102, isAlive: () => true, clock });
    expect(holderPid()).toBe('4102');
    lock.release();
  });

  it('gives a stale lock to only one of two waiters taking it over at once', async () => {
    writeHolder('4100\n');
    let held = 0;
    let maxHeld = 0;
    const track = (lock: Lock): Lock => {
      held += 1;
      maxHeld = Math.max(maxHeld, held);
      return {
        release: () => {
          held -= 1;
          lock.release();
        },
      };
    };
    let raced = false;
    let second: Promise<Lock> | null = null;
    let secondLock: Lock | null = null;
    const isAlive = (pid: number): boolean => {
      if (pid === 4100 && !raced) {
        raced = true;
        // The second waiter takes over between the first one's read of the stale pid and its takeover.
        second = acquireVerifyLock({ file, pid: 4102, isAlive, clock }).then(track);
      }
      return pid !== 4100;
    };
    const waits: number[] = [];
    const first = acquireVerifyLock({
      file,
      pid: 4101,
      isAlive,
      onWait: (pid) => waits.push(pid),
      clock: hookedClock(() => {
        expect(holderPid()).toBe('4102');
        secondLock?.release();
      }),
    }).then(track);
    expect(second).not.toBeNull();
    secondLock = await (second as unknown as Promise<Lock>);
    const firstLock = await first;
    expect(waits).toEqual([4102]);
    expect(maxHeld).toBe(1);
    expect(holderPid()).toBe('4101');
    firstLock.release();
    expect(existsSync(file)).toBe(false);
  });

  it('rejects with an AbortError when the wait is aborted', async () => {
    writeHolder('4101\n');
    const controller = new AbortController();
    const waiting = acquireVerifyLock({
      file,
      pid: 4102,
      isAlive: () => true,
      clock,
      signal: controller.signal,
      onWait: () => controller.abort(),
    });
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    expect(holderPid()).toBe('4101');
  });

  it('continues without the lock after 60 minutes, warns, and leaves the holder file alone', async () => {
    writeHolder('4101\n');
    const warnings: string[] = [];
    const lock = await acquireVerifyLock({
      file,
      pid: 4102,
      isAlive: () => true,
      clock,
      onWarning: (message) => warnings.push(message),
    });
    expect(clock.sleeps).toHaveLength(VERIFY_LOCK_MAX_WAIT_MS / VERIFY_LOCK_POLL_MS);
    expect(warnings).toEqual([
      'waited 60 minutes for the verify lock held by pid 4101; verifying without it',
    ]);
    lock.release();
    expect(holderPid()).toBe('4101');
  });
});

describe('holdVerifyLock', () => {
  it('returns a lock that releases nothing without a verify lock', async () => {
    writeHolder('4101\n');
    const lock = await holdVerifyLock(undefined, {});
    lock.release();
    expect(holderPid()).toBe('4101');
    expect(clock.sleeps).toEqual([]);
  });

  it('holds the verify lock until released', async () => {
    const verifyLock = createVerifyLock({ file, pid: 4102, isAlive: () => true, clock });
    const lock = await holdVerifyLock(verifyLock, {});
    expect(holderPid()).toBe('4102');
    lock.release();
    expect(existsSync(file)).toBe(false);
  });

  it('reports the wait for another holder and rejects with the AbortError on an abort', async () => {
    writeHolder('4101\n');
    const controller = new AbortController();
    const waits: number[] = [];
    const verifyLock = createVerifyLock({ file, pid: 4102, isAlive: () => true, clock });
    const holding = holdVerifyLock(verifyLock, {
      signal: controller.signal,
      onWait: (pid) => {
        waits.push(pid);
        controller.abort();
      },
    });
    await expect(holding).rejects.toMatchObject({ name: 'AbortError' });
    expect(waits).toEqual([4101]);
    expect(holderPid()).toBe('4101');
  });
});
