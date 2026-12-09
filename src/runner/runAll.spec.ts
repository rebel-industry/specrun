import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { createTestDriver, implicitAccount } from '../../test/fakes/fakeDriver.js';
import { createFakeSession, type FakeSegment } from '../../test/fakes/fakeSession.js';
import { ConfigSchema } from '../config/configSchema.js';
import type { EventOf } from '../events/eventSchema.js';
import { readEvents } from '../events/eventStore.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { nullReporter, type RunPlan, type RunReporter } from './reporter.js';
import { planAll, runAll, type RunAllDeps, type RunAllResult } from './runAll.js';
import type { AgentSession } from '../session/agentSession.js';
import type { RunResult } from './runSpec.js';
import { createVerifyLock } from '../verify/verifyLock.js';
import { createStopRequest } from './stopRequest.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

let dir: string;
let repo: string;
let shared: string;
const config = (): ReturnType<typeof ConfigSchema.parse> =>
  ConfigSchema.parse({
    verify: [{ name: 'check', command: 'true' }],
    transcriptsDir: join(dir, 'transcripts'),
  });

/** A spec with one task `<PREFIX>-1`, committed on main. */
function addSpec(name: string, prefix: string, extra: Record<string, unknown> = {}): void {
  const specDir = join(repo, 'specrun', 'specs', name);
  mkdirSync(join(specDir, 'tasks'), { recursive: true });
  const task = {
    id: `${prefix}-1`,
    title: 'One',
    phase: 1,
    needs: [],
    model: 'default',
    size: 'M',
  };
  writeFileSync(join(specDir, 'tasks.yaml'), stringify({ title: name, ...extra, tasks: [task] }));
  writeFileSync(join(specDir, 'tasks', `${prefix}-1.md`), '# brief\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `spec ${name}`);
}

/** `session` runs the merge and every task; `extra` replaces any other dependency. */
function deps(
  segments: FakeSegment[],
  extra: Partial<RunAllDeps> & { session?: AgentSession } = {},
): RunAllDeps {
  const { session = createFakeSession(segments, { gitEnv: env }), ...rest } = extra;
  const clock = createFakeClock(new Date('2026-11-13T10:00:00.000Z'));
  const reporter = rest.reporter ?? nullReporter;
  const signal = rest.signal ?? new AbortController().signal;
  const driver = createTestDriver({
    repoRoot: repo,
    clock,
    session,
    accounts: [implicitAccount()],
    reporter,
    signal,
    run,
    ...(rest.stop === undefined ? {} : { stop: rest.stop }),
  });
  return {
    repoRoot: repo,
    config: config(),
    driver,
    run,
    clock,
    reporter,
    signal,
    version: '0.0.0-test',
    ...rest,
  };
}

const sessionEvents = (spec: string): EventOf<'session.started' | 'session.finished'>[] =>
  readEvents(join(shared, 'specrun', 'specs', spec, 'events.jsonl')).events.filter(
    (e): e is EventOf<'session.started' | 'session.finished'> =>
      (e.t === 'session.started' || e.t === 'session.finished') && e.scope.kind === 'merge',
  );

const runStarted = (spec: string): EventOf<'run.started'>[] =>
  readEvents(join(shared, 'specrun', 'specs', spec, 'events.jsonl')).events.filter(
    (e): e is EventOf<'run.started'> => e.t === 'run.started',
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  shared = join(repo, '.specrun', 'worktrees', '.all');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('runAll', () => {
  it('runs every spec alphabetically in the shared worktree, on one branch', async () => {
    addSpec('beta', 'B');
    addSpec('alpha', 'A');
    const plans: RunPlan[] = [];
    const reporter: RunReporter = { ...nullReporter, plan: (plan) => void plans.push(plan) };
    const result = await runAll(
      { base: 'HEAD', retryBlocked: false },
      deps([{ edits: { 'a.txt': 'a\n' } }, { edits: { 'b.txt': 'b\n' } }], { reporter }),
    );

    expect(result).toMatchObject({ exitCode: 0, merged: 0 });
    expect(result.specs.map((s) => [s.spec, s.outcome.kind, s.tasks.done])).toEqual([
      ['alpha', 'ran', 1],
      ['beta', 'ran', 1],
    ]);
    expect(result.specs[0]?.costUsd).toBeCloseTo(0.1);
    expect(plans.map((p) => [p.spec.title, p.position])).toEqual([
      ['alpha', { index: 1, total: 2 }],
      ['beta', { index: 2, total: 2 }],
    ]);
    expect(runStarted('beta')).toMatchObject([
      { branch: 'specrun/all', options: { workspace: 'shared' } },
    ]);
    // The later spec builds on the earlier one's commits.
    expect(git(repo, 'log', '--format=%s', 'main..specrun/all').split('\n')).toEqual([
      'chore(specrun): beta run log',
      'feat: implement (B-1)',
      'chore(specrun): alpha run log',
      'feat: implement (A-1)',
    ]);
    expect(existsSync(join(repo, '.specrun', 'worktrees', 'alpha'))).toBe(false);
  });

  it('skips specs with nothing to run, without touching their log', async () => {
    addSpec('alpha', 'A');
    addSpec('beta', 'B');
    await runAll({ base: 'HEAD', retryBlocked: false }, deps([{}, {}]));
    const again = await runAll({ base: 'HEAD', retryBlocked: false }, deps([]));

    expect(again.specs.map((s) => s.outcome)).toEqual([
      { kind: 'skipped', reason: 'done' },
      { kind: 'skipped', reason: 'done' },
    ]);
    expect(runStarted('alpha')).toHaveLength(1);
  });

  it('stops at the first spec that does not end done', async () => {
    addSpec('alpha', 'A');
    addSpec('beta', 'B');
    const paused: RunResult = { exitCode: 75, reason: 'paused-weekly' };
    const result = await runAll(
      { base: 'HEAD', retryBlocked: false },
      deps([], { runSpec: () => Promise.resolve(paused) }),
    );
    expect(result).toMatchObject({ exitCode: 75, message: 'alpha: paused-weekly' });
    expect(result.specs.map((s) => s.outcome.kind)).toEqual(['ran', 'not-run']);
  });

  it('runs the next spec with the config the previous one committed (SRD-41)', async () => {
    addSpec('alpha', 'A');
    addSpec('beta', 'B');
    const changed = { ...config(), maxTurns: 42 };
    const seen: number[] = [];
    const reported: number[] = [];
    await runAll(
      { base: 'HEAD', retryBlocked: false },
      deps([], {
        onConfigChange: (c) => void reported.push(c.maxTurns),
        runSpec: (_options, specDeps) => {
          seen.push(specDeps.config.maxTurns);
          specDeps.onConfigChange?.(changed);
          return Promise.resolve({ exitCode: 0, reason: 'done' });
        },
      }),
    );
    expect(seen).toEqual([150, 42]);
    expect(reported).toEqual([42, 42]);
  });

  it('starts no spec after a stop request', async () => {
    addSpec('alpha', 'A');
    const stop = createStopRequest();
    stop.request();
    const result = await runAll({ base: 'HEAD', retryBlocked: false }, deps([], { stop }));
    expect(result).toMatchObject({ exitCode: 0, message: 'stopped on request' });
    expect(result.specs.map((s) => s.outcome.kind)).toEqual(['not-run']);
  });

  it('merges specs committed on the base since the last run', async () => {
    addSpec('alpha', 'A');
    await runAll({ base: 'main', retryBlocked: false }, deps([{}]));
    addSpec('beta', 'B');
    const result = await runAll({ base: 'main', retryBlocked: false }, deps([{}]));

    expect(result.merged).toBe(1);
    expect(result.specs.map((s) => [s.spec, s.outcome.kind])).toEqual([
      ['alpha', 'skipped'],
      ['beta', 'ran'],
    ]);
  });

  it('merges nothing when the wait for the verify lock is aborted (VMD-12)', async () => {
    addSpec('alpha', 'A');
    await runAll({ base: 'main', retryBlocked: false }, deps([{}]));
    addSpec('beta', 'B');
    // A real merge: the shared branch has commits of its own, so main can't fast-forward it.
    expect(() => git(shared, 'merge-base', '--is-ancestor', 'HEAD', 'main')).toThrow();
    const lockFile = join(dir, 'home', '.specrun', 'locks', 'verify.lock');
    mkdirSync(join(dir, 'home', '.specrun', 'locks'), { recursive: true });
    writeFileSync(lockFile, '4242\n');
    const head = git(shared, 'rev-parse', 'HEAD');
    const controller = new AbortController();
    const lines: string[] = [];
    const reporter: RunReporter = {
      ...nullReporter,
      log: (_level, message) => {
        lines.push(message);
        if (message.includes('waits for another specrun verify')) controller.abort();
      },
    };

    const result = await runAll(
      { base: 'main', retryBlocked: false },
      deps([], {
        reporter,
        signal: controller.signal,
        verifyLock: createVerifyLock({
          file: lockFile,
          pid: 1,
          isAlive: (pid) => pid === 4242,
          clock: createFakeClock(new Date('2026-11-13T10:00:00.000Z')),
        }),
      }),
    );

    expect(lines).toContain('merge verify waits for another specrun verify (pid 4242) …');
    expect(result).toMatchObject({ exitCode: 130, merged: 0 });
    expect(result.specs.map((s) => [s.spec, s.outcome.kind])).toEqual([
      ['alpha', 'not-run'],
      ['beta', 'not-run'],
    ]);
    expect(git(shared, 'rev-parse', 'HEAD')).toBe(head);
    expect(existsSync(join(git(shared, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'))).toBe(
      false,
    );
    expect(git(shared, 'status', '--porcelain')).toBe('');
    expect(readFileSync(lockFile, 'utf8')).toBe('4242\n');
  });

  it('undoes a merge whose verify fails, with the hint to fix it on the base', async () => {
    addSpec('alpha', 'A');
    await runAll({ base: 'main', retryBlocked: false }, deps([{ edits: { 'a.txt': 'a\n' } }]));
    addSpec('beta', 'B');
    const head = git(shared, 'rev-parse', 'HEAD');
    const red = ConfigSchema.parse({
      verify: [{ name: 'check', command: 'false' }],
      transcriptsDir: join(dir, 'transcripts'),
    });

    const result = runAll({ base: 'main', retryBlocked: false }, deps([], { config: red }));
    await expect(result).rejects.toThrow(
      'Verify failed after merging main into specrun/all (merge undone)',
    );
    await expect(result).rejects.toMatchObject({
      code: 'git-failed',
      // The temp dir may resolve through a symlink (macOS /private/var): match the path's end.
      details: expect.arrayContaining([
        expect.stringMatching(
          /^fix it on main, or merge by hand in .*\.specrun\/worktrees\/\.all$/,
        ),
      ]) as unknown,
    });
    expect(git(shared, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(shared, 'status', '--porcelain')).toBe('');
  });

  describe('when the base conflicts with the shared branch', () => {
    beforeEach(async () => {
      writeFileSync(join(repo, 'shared.txt'), 'base\n');
      addSpec('alpha', 'A');
      await runAll(
        { base: 'main', retryBlocked: false },
        deps([{ edits: { 'shared.txt': 'all\n' } }]),
      );
      writeFileSync(join(repo, 'shared.txt'), 'main\n');
      addSpec('beta', 'B');
    });

    const conflicted = (cwd: string): void =>
      expect(readFileSync(join(cwd, 'shared.txt'), 'utf8')).toContain('<<<<<<<');
    const resolved = { inspect: conflicted, edits: { 'shared.txt': 'main\nall\n' } };
    const firstParents = (): string[] =>
      git(shared, 'log', '--first-parent', '--format=%s', '-4').split('\n');

    /** The merge is undone, nothing ran, every spec is `not-run`. */
    const expectUndone = (result: RunAllResult): void => {
      expect(result.merged).toBe(0);
      expect(result.specs.map((s) => [s.spec, s.outcome.kind])).toEqual([
        ['alpha', 'not-run'],
        ['beta', 'not-run'],
      ]);
      expect(git(shared, 'status', '--porcelain')).toBe('');
      expect(readFileSync(join(shared, 'shared.txt'), 'utf8')).toBe('all\n');
      expect(existsSync(join(git(shared, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD'))).toBe(
        false,
      );
    };

    it('commits the merge without run logs, then the merge session log to every spec (DSD-10)', async () => {
      const session = createFakeSession([resolved, {}], { gitEnv: env });
      const trailed = { ...config(), commitTrailers: ['Specrun-Run: all'] };
      const result = await runAll(
        { base: 'main', retryBlocked: false },
        deps([], { session, config: trailed }),
      );

      expect(session.inputs[0]?.prompt).toContain('conflicts in: shared.txt');
      expect(result.merged).toBe(1);
      expect(result.specs.map((s) => [s.spec, s.outcome.kind])).toEqual([
        ['alpha', 'skipped'],
        ['beta', 'ran'],
      ]);
      expect(firstParents()).toEqual([
        'chore(specrun): beta run log',
        'feat: implement (B-1)',
        'chore(specrun): run --all merge session log',
        'Merge main into specrun/all',
      ]);
      const mergeCommit = git(shared, 'log', '--merges', '--format=%H', '-1');
      expect(git(shared, 'log', '-1', '--format=%B', mergeCommit)).toBe(
        'Merge main into specrun/all\n\nConflicts resolved by a specrun session: shared.txt\n\n' +
          'Specrun-Run: all',
      );
      expect(git(shared, 'show', `${mergeCommit}:shared.txt`)).toBe('main\nall');
      expect(git(shared, 'diff', '--name-only', `${mergeCommit}^1`, mergeCommit)).not.toContain(
        'events.jsonl',
      );
      const logCommit = git(shared, 'log', '--format=%H', '--grep=merge session log', '-1');
      expect(git(shared, 'rev-parse', `${logCommit}^`)).toBe(mergeCommit);
      expect(git(shared, 'show', '--name-only', '--format=', logCommit).split('\n')).toEqual([
        'specrun/specs/alpha/events.jsonl',
        'specrun/specs/beta/events.jsonl',
      ]);
      for (const spec of ['alpha', 'beta']) {
        expect(sessionEvents(spec).map((e) => e.t)).toEqual([
          'session.started',
          'session.finished',
        ]);
      }
      const [started] = sessionEvents('beta');
      expect(sessionEvents('alpha')[0]).toEqual(started);
    });

    it('ends the run when a stop is requested during the merge', async () => {
      const stop = createStopRequest();
      const session = createFakeSession(
        [
          {
            outcome: 'interrupted',
            toolCall: null,
            inspect: (cwd) => {
              conflicted(cwd);
              stop.request();
            },
          },
        ],
        { gitEnv: env },
      );
      const result = await runAll(
        { base: 'main', retryBlocked: false },
        deps([], { session, stop }),
      );

      expect(result).toMatchObject({ exitCode: 0, message: 'stopped on request' });
      expectUndone(result);
      expect(firstParents()[0]).toBe('chore(specrun): run --all merge session log');
    });

    it('ends the run with exit 75 when the weekly limit is reached during the merge', async () => {
      const at = new Date('2026-11-13T10:00:00.000Z');
      const resetsAt = new Date('2026-11-13T11:00:00.000Z');
      const usage = {
        session: { leftPercent: 90, resetsAt },
        weekly: { leftPercent: 2, resetsAt: new Date('2026-11-14T11:00:00.000Z') },
        source: 'probe' as const,
        at,
        rejected: false,
      };
      const session = createFakeSession(
        [
          {
            outcome: 'limit',
            toolCall: null,
            limitResetsAt: resetsAt,
            usage,
            inspect: conflicted,
          },
        ],
        { gitEnv: env },
      );
      const result = await runAll({ base: 'main', retryBlocked: false }, deps([], { session }));

      expect(result).toMatchObject({
        exitCode: 75,
        message: 'weekly usage left below the minimum',
      });
      expectUndone(result);
    });

    it('ends the run with exit 130 when it is interrupted during the merge', async () => {
      const controller = new AbortController();
      const session = createFakeSession(
        [
          {
            outcome: 'interrupted',
            toolCall: null,
            inspect: (cwd) => {
              conflicted(cwd);
              controller.abort();
            },
          },
        ],
        { gitEnv: env },
      );
      const result = await runAll(
        { base: 'main', retryBlocked: false },
        deps([], { session, signal: controller.signal }),
      );

      expect(result).toMatchObject({ exitCode: 130 });
      expectUndone(result);
    });
  });

  it('refuses before anything runs when a spec has its own worktree or branch', async () => {
    addSpec('alpha', 'A');
    addSpec('beta', 'B');
    git(repo, 'branch', 'specrun/beta');
    await expect(runAll({ base: 'HEAD', retryBlocked: false }, deps([]))).rejects.toMatchObject({
      code: 'worktree-exists',
      details: ['beta: own branch specrun/beta', expect.stringContaining('close them first')],
    });
    expect(existsSync(shared)).toBe(false);
  });

  it('refuses a spec whose custom branch already exists', async () => {
    addSpec('alpha', 'A', { branch: 'feature/alpha' });
    git(repo, 'branch', 'feature/alpha');
    await expect(runAll({ base: 'HEAD', retryBlocked: false }, deps([]))).rejects.toMatchObject({
      code: 'worktree-exists',
      details: ['alpha: own branch feature/alpha', expect.stringContaining('close them first')],
    });
    expect(existsSync(shared)).toBe(false);
  });

  it('refuses a spec that sets its own branch', async () => {
    addSpec('alpha', 'A', { branch: 'feature/alpha' });
    await expect(runAll({ base: 'HEAD', retryBlocked: false }, deps([]))).rejects.toMatchObject({
      code: 'spec-invalid',
      details: [
        expect.stringContaining('alpha: tasks.yaml sets branch feature/alpha'),
        expect.any(String),
      ],
    });
  });
});

describe('planAll', () => {
  it('lists an existing custom spec branch as a conflict', async () => {
    addSpec('alpha', 'A', { branch: 'feature/alpha' });
    git(repo, 'branch', 'feature/alpha');
    const plan = await planAll(
      { base: 'HEAD', retryBlocked: false },
      { repoRoot: repo, config: config(), run },
    );
    expect(plan.conflicts).toContain('alpha: own branch feature/alpha');
  });

  it('lists what would run and why it would refuse, changing nothing', async () => {
    addSpec('alpha', 'A');
    addSpec('beta', 'B');
    git(repo, 'branch', 'specrun/beta');
    const plan = await planAll(
      { base: 'HEAD', retryBlocked: false },
      { repoRoot: repo, config: config(), run },
    );

    expect(plan).toEqual({
      specs: [
        {
          spec: 'alpha',
          kind: 'todo',
          tasks: { done: 0, total: 1, blocked: 0, costUsd: 0 },
          runnable: 1,
        },
        {
          spec: 'beta',
          kind: 'todo',
          tasks: { done: 0, total: 1, blocked: 0, costUsd: 0 },
          runnable: 1,
        },
      ],
      conflicts: ['beta: own branch specrun/beta'],
      baseCommits: null,
    });
    expect(existsSync(shared)).toBe(false);
  });
});
