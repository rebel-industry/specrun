import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import type { SpecrunEvent } from '../events/eventSchema.js';
import { EVENTS_FILE, readEvents } from '../events/eventStore.js';
import { worktreePath } from '../git/worktree.js';
import { acquireLock, isProcessAlive, lockFile, readLockPid, type Lock } from '../runner/lock.js';
import { loadSpec, SPEC_FILE, specDir } from '../spec/loadSpec.js';

/** `run --all` (SRD-31): one worktree, lock and branch for every spec it runs. */
export const SHARED_ID = '.all';
export const SHARED_BRANCH = 'specrun/all';
/** Every spec run in place shares the main checkout, so only one of them may run at a time. */
export const CHECKOUT_LOCK = '.checkout';

export interface WorkspaceDeps {
  repoRoot: string;
  config: Config;
  /** Defaults to `isProcessAlive`; tests inject it to fake live lock holders. */
  isAlive?: (pid: number) => boolean;
}

/** Where a spec's workspace is: its own worktree, the shared one, or the main checkout. */
export type WorkspaceKind = 'own' | 'shared' | 'checkout';

export interface SpecWorkspace {
  name: string;
  kind: WorkspaceKind;
  /** Root the spec is read from: the worktree while it exists (SRD-4), else the checkout. */
  path: string;
  worktree: string | null;
  /** Whether a run of this spec belongs in the shared workspace. */
  shared: boolean;
  eventsFile: string;
  /** The branch a run of this spec works on; reads tasks.yaml on each call. */
  branch(): string;
  /** Pid of the live run holding the spec's lock, or null. */
  heldBy(): number | null;
  refuseWhileRunning(hint: string): void;
}

export interface SharedWorkspace {
  path: string;
  worktree: string | null;
  branch: typeof SHARED_BRANCH;
  heldBy(): number | null;
  refuseWhileRunning(hint: string): void;
}

export function sharedWorktreePath(repoRoot: string): string {
  return worktreePath(repoRoot, SHARED_ID);
}

/** The spec's own branch: the one tasks.yaml names, else `specrun/<name>`. */
export function specBranch(name: string, spec: { branch?: string | undefined }): string {
  return spec.branch ?? `specrun/${name}`;
}

/** Branch of the spec's latest run; null before its first run. */
function lastRunBranch(events: readonly SpecrunEvent[]): string | null {
  const started = events.findLast((event) => event.t === 'run.started');
  return started?.t === 'run.started' ? started.branch : null;
}

/** Whether the spec's log says it last ran on the shared branch. */
export function ranShared(root: string, config: Config, spec: string): boolean {
  const file = join(specDir(root, config, spec), EVENTS_FILE);
  return lastRunBranch(readEvents(file).events) === SHARED_BRANCH;
}

function lockHolder(deps: WorkspaceDeps, name: string): number | null {
  const pid = readLockPid(lockFile(deps.repoRoot, name));
  const isAlive = deps.isAlive ?? isProcessAlive;
  return pid !== null && isAlive(pid) ? pid : null;
}

function refuseWhileHeld(deps: WorkspaceDeps, name: string, hint: string): void {
  const pid = lockHolder(deps, name);
  if (pid === null) return;
  throw new SpecrunError('locked', `A run holds the lock of "${name}" (pid ${pid})`, [hint]);
}

/**
 * The shared worktree holds a copy of every spec, but only those that ran there live in it —
 * the others' copies are as stale as the main checkout's.
 */
function locate(repoRoot: string, config: Config, spec: string): WorkspaceKind {
  if (existsSync(worktreePath(repoRoot, spec))) return 'own';
  const shared = sharedWorktreePath(repoRoot);
  if (
    existsSync(join(specDir(shared, config, spec), SPEC_FILE)) &&
    ranShared(shared, config, spec)
  ) {
    return 'shared';
  }
  return 'checkout';
}

function kindPath(repoRoot: string, kind: WorkspaceKind, spec: string): string {
  switch (kind) {
    case 'own':
      return worktreePath(repoRoot, spec);
    case 'shared':
      return sharedWorktreePath(repoRoot);
    case 'checkout':
      return repoRoot;
  }
}

export function specWorkspace(deps: WorkspaceDeps, spec: string): SpecWorkspace {
  const { repoRoot, config } = deps;
  const kind = locate(repoRoot, config, spec);
  const path = kindPath(repoRoot, kind, spec);
  // In place (`"worktree": false`) there is no shared worktree; the checked-out log decides.
  const shared = config.worktree ? kind === 'shared' : ranShared(repoRoot, config, spec);
  return {
    name: spec,
    kind,
    path,
    worktree: kind === 'checkout' ? null : path,
    shared,
    eventsFile: join(specDir(path, config, spec), EVENTS_FILE),
    branch: () => (shared ? SHARED_BRANCH : specBranch(spec, loadSpec(path, config, spec).spec)),
    heldBy: () => lockHolder(deps, spec),
    refuseWhileRunning: (hint) => refuseWhileHeld(deps, spec, hint),
  };
}

export function sharedWorkspace(deps: WorkspaceDeps): SharedWorkspace {
  const candidate = sharedWorktreePath(deps.repoRoot);
  const worktree = existsSync(candidate) ? candidate : null;
  return {
    path: worktree ?? deps.repoRoot,
    worktree,
    branch: SHARED_BRANCH,
    heldBy: () => lockHolder(deps, SHARED_ID),
    refuseWhileRunning: (hint) => refuseWhileHeld(deps, SHARED_ID, hint),
  };
}

/**
 * The locks a run takes, always in the same order so concurrent runs can't deadlock: its specs,
 * the shared worktree's, and the checkout's when it runs in place. All or none.
 */
export function acquireRunLocks(
  deps: WorkspaceDeps & { pid?: number },
  run: { specs: readonly string[]; shared: boolean },
): Lock {
  const pid = deps.pid ?? process.pid;
  const isAlive = deps.isAlive ?? isProcessAlive;
  const names = [
    ...run.specs,
    ...(run.shared ? [SHARED_ID] : []),
    ...(deps.config.worktree ? [] : [CHECKOUT_LOCK]),
  ];
  const locks: Lock[] = [];
  const releaseAll = (): void => {
    for (const lock of [...locks].reverse()) lock.release();
  };
  try {
    for (const name of names) locks.push(acquireLock(lockFile(deps.repoRoot, name), pid, isAlive));
  } catch (error) {
    releaseAll();
    throw error;
  }
  return { release: releaseAll };
}
