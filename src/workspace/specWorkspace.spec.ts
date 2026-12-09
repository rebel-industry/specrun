import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { eventLine, makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { lockFile } from '../runner/lock.js';
import {
  acquireRunLocks,
  sharedWorkspace,
  specBranch,
  specWorkspace,
  type WorkspaceDeps,
} from './specWorkspace.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
const inPlace = { ...config, worktree: false };
const started = (branch: string): string =>
  eventLine({ t: 'run.started', spec: 'demo', branch, base: 'HEAD', version: '0', options: {} });
const LIVE_PID = 4242;
const DEAD_PID = 9191;
const isAlive = (pid: number): boolean => pid === LIVE_PID;

let repo: string;
let shared: string;
let deps: WorkspaceDeps;
beforeEach(() => {
  repo = makeTempRepo();
  writeDemoSpec(repo);
  shared = join(repo, '.specrun', 'worktrees', '.all');
  deps = { repoRoot: repo, config, isAlive };
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const demoDir = (root: string): string => join(root, 'specrun', 'specs', 'demo');
const writeLock = (name: string, pid: number): void => {
  const file = lockFile(repo, name);
  mkdirSync(join(repo, '.specrun', 'locks'), { recursive: true });
  writeFileSync(file, `${pid}\n`);
};
const withBranch = (root: string, branch: string): void => {
  const file = join(demoDir(root), 'tasks.yaml');
  writeFileSync(
    file,
    stringify({
      title: 'Demo',
      branch,
      tasks: [{ id: 'D-1', title: 'First', phase: 1, needs: [], model: 'default', size: 'S' }],
    }),
  );
  rmSync(join(demoDir(root), 'tasks', 'D-2.md'));
};

describe('specWorkspace', () => {
  it('is the main checkout without worktrees', () => {
    const workspace = specWorkspace(deps, 'demo');
    expect(workspace).toMatchObject({
      name: 'demo',
      kind: 'checkout',
      path: repo,
      worktree: null,
      shared: false,
    });
  });

  it('is the shared worktree only once the spec ran there', () => {
    const copy = writeDemoSpec(shared);
    expect(specWorkspace(deps, 'demo').kind).toBe('checkout');
    writeFileSync(join(copy, 'events.jsonl'), started('specrun/all'));
    expect(specWorkspace(deps, 'demo')).toMatchObject({
      kind: 'shared',
      path: shared,
      worktree: shared,
      shared: true,
    });
  });

  it('prefers the spec own worktree', () => {
    writeFileSync(join(writeDemoSpec(shared), 'events.jsonl'), started('specrun/all'));
    const own = join(repo, '.specrun', 'worktrees', 'demo');
    mkdirSync(own, { recursive: true });
    expect(specWorkspace(deps, 'demo')).toMatchObject({
      kind: 'own',
      path: own,
      worktree: own,
      shared: false,
    });
  });

  it('follows the checked-out log with "worktree": false', () => {
    const inPlaceDeps = { ...deps, config: inPlace };
    writeFileSync(join(demoDir(repo), 'events.jsonl'), started('specrun/all'));
    expect(specWorkspace(inPlaceDeps, 'demo').shared).toBe(true);
    writeFileSync(join(demoDir(repo), 'events.jsonl'), started('specrun/demo'));
    expect(specWorkspace(inPlaceDeps, 'demo').shared).toBe(false);
  });

  it('has the events file of the spec in its path', () => {
    expect(specWorkspace(deps, 'demo').eventsFile).toBe(join(demoDir(repo), 'events.jsonl'));
    writeFileSync(join(writeDemoSpec(shared), 'events.jsonl'), started('specrun/all'));
    expect(specWorkspace(deps, 'demo').eventsFile).toBe(join(demoDir(shared), 'events.jsonl'));
  });
});

describe('specBranch', () => {
  it('defaults to specrun/<name>', () => {
    expect(specBranch('checkout-redesign', {})).toBe('specrun/checkout-redesign');
  });

  it('uses the branch the spec names', () => {
    expect(specBranch('checkout-redesign', { branch: 'feature/checkout' })).toBe(
      'feature/checkout',
    );
  });
});

describe('branch()', () => {
  it('is the default branch of a spec in its own worktree', () => {
    const own = join(repo, '.specrun', 'worktrees', 'demo');
    writeDemoSpec(own);
    expect(specWorkspace(deps, 'demo').branch()).toBe('specrun/demo');
  });

  it('is the branch tasks.yaml names', () => {
    withBranch(repo, 'feature/onboarding');
    expect(specWorkspace(deps, 'demo').branch()).toBe('feature/onboarding');
  });

  it('is the shared branch for a spec in the shared workspace', () => {
    const copy = writeDemoSpec(shared);
    withBranch(shared, 'feature/onboarding');
    writeFileSync(join(copy, 'events.jsonl'), started('specrun/all'));
    expect(specWorkspace(deps, 'demo').branch()).toBe('specrun/all');
  });

  it('is the shared branch in place when the checked-out log last ran there', () => {
    writeFileSync(join(demoDir(repo), 'events.jsonl'), started('specrun/all'));
    expect(specWorkspace({ ...deps, config: inPlace }, 'demo').branch()).toBe('specrun/all');
  });

  it('reads tasks.yaml only when asked', () => {
    writeFileSync(join(demoDir(repo), 'tasks.yaml'), 'tasks: [unclosed');
    const workspace = specWorkspace(deps, 'demo');
    expect(() => workspace.branch()).toThrow();
  });
});

describe('sharedWorkspace', () => {
  it('is the main checkout without the shared worktree', () => {
    expect(sharedWorkspace(deps)).toMatchObject({
      path: repo,
      worktree: null,
      branch: 'specrun/all',
    });
  });

  it('is the shared worktree when it exists', () => {
    mkdirSync(shared, { recursive: true });
    expect(sharedWorkspace(deps)).toMatchObject({
      path: shared,
      worktree: shared,
      branch: 'specrun/all',
    });
  });
});

describe('heldBy', () => {
  it('is null without a lock', () => {
    expect(specWorkspace(deps, 'demo').heldBy()).toBeNull();
    expect(sharedWorkspace(deps).heldBy()).toBeNull();
  });

  it('is null when the holder is dead', () => {
    writeLock('demo', DEAD_PID);
    writeLock('.all', DEAD_PID);
    expect(specWorkspace(deps, 'demo').heldBy()).toBeNull();
    expect(sharedWorkspace(deps).heldBy()).toBeNull();
  });

  it('is the pid of a live holder', () => {
    writeLock('demo', LIVE_PID);
    expect(specWorkspace(deps, 'demo').heldBy()).toBe(LIVE_PID);
    expect(sharedWorkspace(deps).heldBy()).toBeNull();
    writeLock('.all', LIVE_PID);
    expect(sharedWorkspace(deps).heldBy()).toBe(LIVE_PID);
  });
});

describe('refuseWhileRunning', () => {
  const hint = 'Stop the run first, then archive the spec.';

  it('throws while a live run holds the lock', () => {
    writeLock('demo', LIVE_PID);
    expect(() => specWorkspace(deps, 'demo').refuseWhileRunning(hint)).toThrow(
      expect.objectContaining({
        code: 'locked',
        summary: `A run holds the lock of "demo" (pid ${LIVE_PID})`,
        details: [hint],
      }),
    );
  });

  it('throws for the shared workspace under its lock name', () => {
    writeLock('.all', LIVE_PID);
    expect(() => sharedWorkspace(deps).refuseWhileRunning(hint)).toThrow(
      expect.objectContaining({
        code: 'locked',
        summary: `A run holds the lock of ".all" (pid ${LIVE_PID})`,
        details: [hint],
      }),
    );
  });

  it('passes without a live holder', () => {
    writeLock('demo', DEAD_PID);
    expect(() => specWorkspace(deps, 'demo').refuseWhileRunning(hint)).not.toThrow();
  });
});

describe('acquireRunLocks', () => {
  const runDeps = (): WorkspaceDeps & { pid: number } => ({
    repoRoot: repo,
    config: inPlace,
    isAlive,
    pid: 777,
  });
  const lockedNames = (): string[] =>
    ['alpha', 'beta', '.all', '.checkout'].filter((name) => existsSync(lockFile(repo, name)));

  it('takes the specs, the shared and the checkout lock, in that order', () => {
    const lock = acquireRunLocks(runDeps(), { specs: ['alpha', 'beta'], shared: true });
    for (const name of ['alpha', 'beta', '.all', '.checkout']) {
      expect(readFileSync(lockFile(repo, name), 'utf8').trim()).toBe('777');
    }
    lock.release();
    expect(lockedNames()).toEqual([]);
  });

  it('takes neither the shared nor the checkout lock when not needed', () => {
    const lock = acquireRunLocks({ ...runDeps(), config }, { specs: ['alpha'], shared: false });
    expect(lockedNames()).toEqual(['alpha']);
    lock.release();
  });

  it('stops at a held lock, taking none after it', () => {
    writeLock('beta', LIVE_PID);
    const probed: number[] = [];
    const probe = (pid: number): boolean => {
      probed.push(pid);
      return isAlive(pid);
    };
    expect(() =>
      acquireRunLocks({ ...runDeps(), isAlive: probe }, { specs: ['alpha', 'beta'], shared: true }),
    ).toThrow(
      expect.objectContaining({ code: 'locked', message: expect.stringContaining('beta') }),
    );
    expect(probed).toEqual([LIVE_PID]);
    expect(lockedNames()).toEqual(['beta']);
  });

  it('releases the locks it took when a later one is held', () => {
    writeLock('.all', LIVE_PID);
    expect(() => acquireRunLocks(runDeps(), { specs: ['alpha', 'beta'], shared: true })).toThrow(
      expect.objectContaining({ code: 'locked' }),
    );
    expect(lockedNames()).toEqual(['.all']);
    expect(readFileSync(lockFile(repo, '.all'), 'utf8').trim()).toBe(String(LIVE_PID));
  });
});
