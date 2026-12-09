import { linkSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Clock } from '../limits/clock.js';
import { readLockPid, type Lock } from '../runner/lock.js';

/** Relative to the home dir: one verify at a time on the machine, whatever the repo (CTD-10). */
export const VERIFY_LOCK_FILE = '.specrun/locks/verify.lock';
export const VERIFY_LOCK_POLL_MS = 2_000;
/** After this long a verify runs without the lock, so a lock that never frees stops no run. */
export const VERIFY_LOCK_MAX_WAIT_MS = 60 * 60 * 1_000;

export function verifyLockFile(homedir: string): string {
  return join(homedir, VERIFY_LOCK_FILE);
}

export interface VerifyLockDeps {
  file: string;
  pid: number;
  isAlive: (pid: number) => boolean;
  clock: Clock;
}

/** What one verify passes when it waits for the lock. */
export interface VerifyLockWait {
  /** Aborts the wait with an `AbortError`. */
  signal?: AbortSignal;
  /** Once, when the lock is held by another live process. */
  onWait?: (holder: number) => void;
  /** The wait gave up and the verify runs without the lock. */
  onWarning?: (message: string) => void;
}

/** CTD-11: injected into the run and close deps; without one nothing is locked. */
export interface VerifyLock {
  acquire(wait: VerifyLockWait): Promise<Lock>;
}

export function createVerifyLock(deps: VerifyLockDeps): VerifyLock {
  return { acquire: (wait) => acquireVerifyLock({ ...deps, ...wait }) };
}

const UNLOCKED: Lock = { release: () => undefined };

/**
 * VMD-11: waits for the machine's verify lock and returns it held, so a caller can take it before
 * the work it guards. Without a verify lock nothing is locked; an aborted wait rejects with the
 * `AbortError`.
 */
export async function holdVerifyLock(
  lock: VerifyLock | undefined,
  wait: VerifyLockWait,
): Promise<Lock> {
  if (lock === undefined) return UNLOCKED;
  return lock.acquire(wait);
}

type Attempt =
  { kind: 'held'; lock: Lock } | { kind: 'busy'; holder: number } | { kind: 'contended' };

/**
 * CTD-10: waits until the verify lock is free (polling every 2 s) and takes it. A lock of a dead
 * or unreadable pid is taken over. After 60 minutes it gives up and returns a lock that releases
 * nothing, so the other holder's file stays.
 */
export async function acquireVerifyLock(options: VerifyLockDeps & VerifyLockWait): Promise<Lock> {
  const { file, clock, signal, onWait, onWarning } = options;
  mkdirSync(dirname(file), { recursive: true });
  const started = clock.now().getTime();
  let holder: number | null = null;
  for (;;) {
    const attempt = tryAcquire(options);
    if (attempt.kind === 'held') return attempt.lock;
    if (attempt.kind === 'busy' && holder === null) {
      holder = attempt.holder;
      onWait?.(holder);
    }
    if (clock.now().getTime() - started >= VERIFY_LOCK_MAX_WAIT_MS) {
      const by = holder === null ? '' : ` held by pid ${holder}`;
      onWarning?.(`waited 60 minutes for the verify lock${by}; verifying without it`);
      return UNLOCKED;
    }
    await clock.sleep(VERIFY_LOCK_POLL_MS, signal);
  }
}

function tryAcquire(deps: VerifyLockDeps): Attempt {
  const { file, pid, isAlive } = deps;
  if (create(file, pid)) return { kind: 'held', lock: heldLock(file, pid) };
  const holder = readLockPid(file);
  // The own pid can only be a leftover of an earlier process with the same pid: verifies of one
  // process never nest.
  if (holder !== null && holder !== pid && isAlive(holder)) return { kind: 'busy', holder };
  return takeOver(deps, holder)
    ? { kind: 'held', lock: heldLock(file, pid) }
    : { kind: 'contended' };
}

/**
 * Removing a stale lock and creating the own one are two steps; a takeover guard makes them one
 * for every process, so two waiters taking over at once never both hold the lock. The loser
 * finds a pid other than the stale one under the guard and waits again.
 */
function takeOver(deps: VerifyLockDeps, stale: number | null): boolean {
  const { file, pid, isAlive } = deps;
  const guard = `${file}.takeover`;
  if (!create(guard, pid)) {
    const guardHolder = readLockPid(guard);
    // A guard is held for a few synchronous calls; one of a dead process is a crash leftover.
    // Removed only now, taken on the next poll, so two removers can't both end up holding it.
    if (guardHolder === null || guardHolder === pid || !isAlive(guardHolder)) removeFile(guard);
    return false;
  }
  try {
    if (readLockPid(file) !== stale) return false;
    removeFile(file);
    return create(file, pid);
  } finally {
    removeFile(guard);
  }
}

/** Atomically creates `file` with the pid: a hard link of a complete temp file, never half-written. */
function create(file: string, pid: number): boolean {
  const temp = `${file}.${pid}.tmp`;
  writeFileSync(temp, `${pid}\n`);
  try {
    linkSync(temp, file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  } finally {
    removeFile(temp);
  }
}

function heldLock(file: string, pid: number): Lock {
  return {
    release() {
      // A verify whose lock was taken over (e.g. after a hang) keeps the new holder's file.
      if (readLockPid(file) === pid) removeFile(file);
    },
  };
}

function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
