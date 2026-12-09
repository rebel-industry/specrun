import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import { createFakeSession, type FakeSegment } from '../../test/fakes/fakeSession.js';
import { ANALYZER_VERSION } from '../analytics/metricsSchema.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import type { EventOf, EventType, SpecrunEvent } from '../events/eventSchema.js';
import { readEvents } from '../events/eventStore.js';
import { eventTask } from '../events/taskState.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { createUsageStore, type UsageStore } from '../limits/usageStore.js';
import { runCommand } from '../process/run.js';
import { nullReporter, type RunReporter } from './reporter.js';
import { runSpec, SNAPSHOT_MAX_AGE_MS, type RunAccount, type RunSpecOptions } from './runSpec.js';
import type { WorktreeConfigValidator } from './selfHosted.js';
import { createVerifyLock, verifyLockFile, type VerifyLock } from '../verify/verifyLock.js';
import { createStopRequest, type StopRequest } from './stopRequest.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const START = new Date('2026-11-09T10:00:00.000Z');
const HOUR = 3_600_000;

type TaskDef = {
  id: string;
  phase?: number;
  needs?: string[];
  size?: 'S' | 'M' | 'L' | 'XL';
  projects?: string[];
};

let dir: string;
let repo: string;
let worktree: string;
let clock: FakeClock;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' });

function setupRepo(tasks: TaskDef[]): void {
  const specDir = join(repo, 'specrun', 'specs', 'demo');
  mkdirSync(join(specDir, 'tasks'), { recursive: true });
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  const spec = {
    title: 'Demo',
    tasks: tasks.map((t) => ({
      id: t.id,
      title: `Task ${t.id}`,
      phase: t.phase ?? 1,
      needs: t.needs ?? [],
      model: 'default',
      size: t.size ?? 'M',
      ...(t.projects === undefined ? {} : { projects: t.projects }),
    })),
  };
  writeFileSync(join(specDir, 'tasks.yaml'), stringify(spec));
  for (const t of tasks) writeFileSync(join(specDir, 'tasks', `${t.id}.md`), `# ${t.id} brief\n`);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
}

function makeConfig(overrides: Record<string, unknown> = {}): Config {
  return ConfigSchema.parse({
    verify: [{ name: 'check', command: 'true' }],
    transcriptsDir: join(dir, 'transcripts'),
    ...overrides,
  });
}

function snapshot(sessionLeft: number, weeklyLeft = 80, resetsInMs = HOUR): UsageSnapshot {
  const resetsAt = new Date(clock.now().getTime() + resetsInMs);
  return {
    session: { leftPercent: sessionLeft, resetsAt },
    weekly: { leftPercent: weeklyLeft, resetsAt: new Date(resetsAt.getTime() + 24 * HOUR) },
    source: 'probe',
    at: clock.now(),
    rejected: false,
  };
}

interface Harness {
  config?: Config;
  segments: FakeSegment[];
  probes?: UsageSnapshot[];
  options?: Partial<RunSpecOptions>;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  probeUsage?: () => Promise<UsageSnapshot | null>;
  /** Replaces the `default` account built from `probeUsage` / `probes`. */
  accounts?: [RunAccount, ...RunAccount[]];
  controller?: AbortController;
  reporter?: RunReporter;
  stop?: StopRequest;
  validateWorktreeConfig?: WorktreeConfigValidator;
  usageStore?: UsageStore;
  verifyLock?: VerifyLock;
}

async function start(h: Harness) {
  const session = createFakeSession(h.segments, { gitEnv: env });
  const probes = [...(h.probes ?? [])];
  const config = h.config ?? makeConfig();
  const implicit: RunAccount = {
    name: 'default',
    limits: {
      sessionMinLeft: config.limits.sessionMinLeft,
      weeklyMinLeft: config.limits.weeklyMinLeft,
    },
    env: null,
    probe: h.probeUsage ?? (() => Promise.resolve(probes.shift() ?? null)),
  };
  const result = await runSpec(
    { spec: 'demo', base: 'main', retryBlocked: false, workspace: 'own', ...h.options },
    {
      repoRoot: repo,
      config,
      session,
      run: (cmd, args, opts) => runCommand(cmd, args, { ...opts, env }),
      clock,
      accounts: h.accounts ?? [implicit],
      reporter: h.reporter ?? nullReporter,
      signal: (h.controller ?? new AbortController()).signal,
      ...(h.stop === undefined ? {} : { stop: h.stop }),
      version: '0.0.0-test',
      ...(h.pid === undefined ? {} : { pid: h.pid }),
      ...(h.isAlive === undefined ? {} : { isAlive: h.isAlive }),
      ...(h.validateWorktreeConfig === undefined
        ? {}
        : { validateWorktreeConfig: h.validateWorktreeConfig }),
      ...(h.usageStore === undefined ? {} : { usageStore: h.usageStore }),
      ...(h.verifyLock === undefined ? {} : { verifyLock: h.verifyLock }),
    },
  );
  return { result, session };
}

function events(): SpecrunEvent[] {
  return readEvents(join(worktree, 'specrun', 'specs', 'demo', 'events.jsonl')).events;
}

function ofType<T extends EventType>(t: T): EventOf<T>[] {
  return events().filter((e): e is EventOf<T> => e.t === t);
}

/** Subjects of the spec branch's commits since main, oldest first. */
function subjects(): string[] {
  return git(repo, 'log', '--reverse', '--format=%s', 'main..specrun/demo')
    .split('\n')
    .filter((line) => line !== '');
}

function commitOf(task: string): string {
  const commit = ofType('task.committed').find((e) => e.task === task)?.commit;
  if (commit === undefined) throw new Error(`${task} not committed`);
  return commit;
}

const filesIn = (sha: string): string[] =>
  git(repo, 'show', '--name-only', '--format=', sha).trim().split('\n');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  worktree = join(repo, '.specrun', 'worktrees', 'demo');
  clock = createFakeClock(START);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('runSpec', () => {
  it('runs dependent tasks in order and commits each with events and PROGRESS.md', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const { result, session } = await start({
      segments: [
        {
          edits: { 'one.txt': '1\n' },
          payload: { commitMessage: 'feat: one', notes: ['one.txt exports ONE'] },
        },
        { edits: { 'two.txt': '2\n' }, payload: { commitMessage: 'feat: two' } },
      ],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(subjects()).toEqual([
      'feat: one (A-1)',
      'feat: two (A-2)',
      'chore(specrun): demo run log',
    ]);
    const first = commitOf('A-1');
    expect(git(repo, 'log', '-1', '--format=%B', first)).toContain(
      'Specrun-Task: A-1\nSpecrun-Session: session-1',
    );
    expect(filesIn(first)).toEqual([
      'one.txt',
      'specrun/specs/demo/PROGRESS.md',
      'specrun/specs/demo/events.jsonl',
    ]);
    expect(git(repo, 'show', `${first}:specrun/specs/demo/PROGRESS.md`)).toMatch(
      /\| A-1 +\|.*\| done /,
    );
    expect(filesIn(commitOf('A-2'))).toContain('two.txt');
    expect(session.inputs[1]?.prompt).toContain('one.txt exports ONE');
    expect(session.inputs[1]?.resumeSessionId).toBeNull();
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(ofType('run.finished').map((e) => e.reason)).toEqual(['done']);
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true, true]);
  });

  it('records an analytics.session event after each session.finished', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({
      segments: [{ tools: [{ name: 'Read', input: { file_path: '/x/a.ts' } }] }],
    });
    const types = events()
      .map((e) => e.t)
      .filter((t) => t === 'session.finished' || t === 'analytics.session');
    expect(types).toEqual(['session.finished', 'analytics.session']);
    expect(ofType('analytics.session')).toMatchObject([
      {
        scope: { kind: 'task', task: 'A-1' },
        sessionId: 'session-1',
        segment: 0,
        analyzerVersion: ANALYZER_VERSION,
      },
    ]);
  });

  it('logs a new session id with session.identified before session.finished (RBD-18)', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'limit', toolCall: null }, {}] });
    const types = events()
      .map((e) => e.t)
      .filter((t) => t.startsWith('session.'));
    // The resumed segment already knows its id and logs none.
    expect(types).toEqual([
      'session.started',
      'session.identified',
      'session.finished',
      'session.started',
      'session.finished',
    ]);
    expect(ofType('session.identified')).toMatchObject([
      { scope: { kind: 'task', task: 'A-1' }, sessionId: 'session-1', segment: 0 },
    ]);
  });

  it('only logs when the transcript is broken', async () => {
    setupRepo([{ id: 'A-1' }]);
    const logs: string[] = [];
    const { result } = await start({
      segments: [{ transcript: 'broken' }],
      reporter: { ...nullReporter, log: (_level, message) => void logs.push(message) },
    });
    expect(result.reason).toBe('done');
    expect(ofType('analytics.session')).toHaveLength(0);
    expect(logs.some((m) => m.includes('analytics for A-1 failed'))).toBe(true);
  });

  it('reports the phases and the plan, and warns once while the usage probe fails', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const seen: string[] = [];
    const { result } = await start({
      segments: [{ edits: { 'one.txt': '1' } }, { edits: { 'two.txt': '2' } }],
      reporter: {
        ...nullReporter,
        plan: ({ spec }) => void seen.push(`plan ${spec.tasks.map((t) => t.id).join(',')}`),
        phase: (phase) =>
          void seen.push(
            phase.kind === 'verify-step'
              ? `${phase.kind} ${phase.finished.name} → ${phase.next ?? '-'}`
              : 'task' in phase
                ? `${phase.kind} ${phase.task}`
                : phase.kind,
          ),
        log: (level, message) => void seen.push(`${level}: ${message}`),
      },
    });

    expect(result.reason).toBe('done');
    expect(seen).toEqual([
      'worktree',
      'plan A-1,A-2',
      'usage',
      'warn: usage probe failed — running without limit data',
      'agent A-1',
      'verify A-1',
      'verify-step check → -',
      'commit A-1',
      'usage',
      'agent A-2',
      'verify A-2',
      'verify-step check → -',
      'commit A-2',
    ]);
  });

  it('adds the verifyFinal steps only to the last task', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const { result } = await start({
      config: makeConfig({ verifyFinal: [{ name: 'all', command: 'true' }] }),
      segments: [{ edits: { 'one.txt': '1' } }, { edits: { 'two.txt': '2' } }],
    });
    expect(result.reason).toBe('done');
    expect(
      ofType('verify.finished').map((e) => [e.task, e.steps.map((step) => step.name)]),
    ).toEqual([
      ['A-1', ['check']],
      ['A-2', ['check', 'all']],
    ]);
  });

  it("runs the task's project steps and the global ones, verifyFinal by the spec (MRD-7)", async () => {
    setupRepo([
      { id: 'A-1', projects: ['storefront'] },
      { id: 'A-2', needs: ['A-1'], projects: ['backoffice'] },
    ]);
    const { result } = await start({
      config: makeConfig({
        projects: [
          { name: 'storefront', root: 'apps/storefront' },
          { name: 'backoffice', root: 'apps/backoffice' },
        ],
        verify: [
          { name: 'storefront-lint', command: 'true', projects: ['storefront'] },
          { name: 'check', command: 'true' },
          { name: 'backoffice-lint', command: 'true', projects: ['backoffice'] },
        ],
        verifyFinal: [
          { name: 'storefront-e2e', command: 'true', projects: ['storefront'] },
          { name: 'backoffice-e2e', command: 'true', projects: ['backoffice'] },
        ],
      }),
      segments: [{ edits: { 'one.txt': '1' } }, { edits: { 'two.txt': '2' } }],
    });
    expect(result.reason).toBe('done');
    expect(
      ofType('verify.finished').map((e) => [e.task, e.steps.map((step) => step.name)]),
    ).toEqual([
      ['A-1', ['storefront-lint', 'check']],
      // The spec names no projects, so its final checks are every project's.
      ['A-2', ['check', 'backoffice-lint', 'storefront-e2e', 'backoffice-e2e']],
    ]);
  });

  it('resumes the same session with the failure summary when verify is red, then commits', async () => {
    setupRepo([{ id: 'A-1' }]);
    const counter = join(dir, 'count');
    const check = `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; echo "Error: run $n"; [ $n -ge 3 ]`;
    const { result, session } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: check }] }),
      segments: [{ edits: { 'a.txt': 'a' } }, {}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('session.started').map((e) => e.reason)).toEqual(['start', 'verify-fix']);
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
    expect(session.inputs[1]?.previous?.costUsd).toBe(0.1);
    expect(session.inputs[1]?.prompt).toContain('fix round 1 of 2');
    expect(session.inputs[1]?.prompt).toContain('Error: run 2');
    expect(ofType('verify.finished').map((e) => [e.round, e.ok])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(ofType('session.started').map((e) => e.segment)).toEqual([0, 1]);
    expect(subjects()).toEqual(['feat: implement (A-1)', 'chore(specrun): demo run log']);
  });

  it('passes the compaction window and the full task prompt to every segment of an XL task (CTD-5, CTD-6)', async () => {
    setupRepo([{ id: 'A-1', size: 'XL' }]);
    const counter = join(dir, 'count');
    const check = `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; echo "Error: run $n"; [ $n -ge 3 ]`;
    const { result, session } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: check }] }),
      segments: [{ edits: { 'a.txt': 'a' } }, {}],
    });

    expect(result.exitCode).toBe(0);
    const [first, resumed] = session.inputs;
    expect(first?.compaction).toEqual({ window: 150_000, taskPrompt: first?.prompt });
    expect(first?.prompt).toContain('# A-1 brief');
    expect(resumed?.resumeSessionId).toBe('session-1');
    // The resumed segment prompts with its follow-up text; the hook carries the full prompt.
    expect(resumed?.prompt).toContain('fix round 1 of 2');
    expect(resumed?.prompt).not.toContain('# A-1 brief');
    expect(resumed?.compaction?.window).toBe(150_000);
    expect(resumed?.compaction?.taskPrompt).toContain('# A-1 brief');
    expect(resumed?.compaction?.taskPrompt).toBe(first?.prompt);
    expect(ofType('session.started')[1]?.prompt).toEqual({
      protocol: 0,
      spec: 0,
      brief: 0,
      deps: 0,
    });
  });

  it('passes no compaction for a size without compactAt', async () => {
    setupRepo([{ id: 'A-1', size: 'S' }]);
    const { session } = await start({ segments: [{ edits: { 'a.txt': 'a' } }] });
    expect(session.inputs[0]?.compaction).toBeNull();
  });

  it('commits without a fix round when a red verify step is green on its rerun (CTD-8)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const counter = join(dir, 'count');
    const check = `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; [ $n -ge 2 ]`;
    const { result } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: check }] }),
      segments: [{ edits: { 'a.txt': 'a' } }],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('session.started').map((e) => e.reason)).toEqual(['start']);
    expect(ofType('verify.finished').map((e) => [e.ok, e.steps[0]?.rerun])).toEqual([[true, true]]);
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-1']);
  });

  it('stages the work while verify runs and unstages it before a fix session (SRD-42)', async () => {
    writeFileSync(join(repo, 'gen.txt'), 'v1');
    setupRepo([{ id: 'A-1' }]);
    let stagedAtFix: string | null = null;
    // Regenerating gen.txt must not count as a change; ok.txt only comes with the fix round.
    const command = 'printf v2 > gen.txt && git diff --exit-code -- gen.txt && test -f ok.txt';
    const { result } = await start({
      config: makeConfig({ verifyFixRounds: 1, verify: [{ name: 'regen', command }] }),
      segments: [
        { edits: { 'gen.txt': 'v2' } },
        {
          inspect: (cwd) => {
            stagedAtFix = git(cwd, 'diff', '--cached', '--name-only');
          },
          edits: { 'ok.txt': 'ok' },
        },
      ],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([false, true]);
    expect(stagedAtFix).toBe('');
    expect(filesIn(commitOf('A-1'))).toEqual(expect.arrayContaining(['gen.txt', 'ok.txt']));
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('writes the index before verify and commits it with the task (IXD-11)', async () => {
    mkdirSync(join(repo, makeConfig().featuresDir), { recursive: true });
    writeFileSync(
      join(repo, makeConfig().featuresDir, 'README.md'),
      '# Features\n\n## Features\n\n| ID | Title | Summary |\n| --- | --- | --- |\n| billing/invoices | Invoices | Bills customers |\n',
    );
    setupRepo([{ id: 'A-1' }]);
    const config = makeConfig();
    const { result } = await start({
      config: makeConfig({ verify: [{ name: 'index', command: `test -f ${config.indexFile}` }] }),
      segments: [{ edits: { 'note.txt': 'x' } }],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true]);
    expect(filesIn(commitOf('A-1'))).toContain(config.indexFile);
  });

  it('creates no index file without a feature map or adrDir', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result } = await start({ segments: [{ edits: { 'note.txt': 'x' } }] });

    expect(result.exitCode).toBe(0);
    expect(existsSync(join(worktree, makeConfig().indexFile))).toBe(false);
  });

  it('blocks and parks a task that stays red, skips its dependents and runs the rest', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }, { id: 'A-3' }]);
    const { result, session } = await start({
      config: makeConfig({
        verifyFixRounds: 1,
        verify: [{ name: 'check', command: 'test ! -f fail.txt' }],
      }),
      segments: [{ edits: { 'fail.txt': 'x' } }, {}, { edits: { 'ok.txt': 'ok' } }],
    });

    expect(result).toEqual({
      exitCode: 0,
      reason: 'done',
      message: 'nothing runnable: A-2 wait for blocked tasks',
    });
    expect(session.inputs).toHaveLength(3);
    const [blocked] = ofType('task.blocked');
    expect(blocked).toMatchObject({
      task: 'A-1',
      source: 'verify',
      parkedRef: 'refs/specrun/parked/demo/A-1',
    });
    expect(git(repo, 'show', 'refs/specrun/parked/demo/A-1:fail.txt')).toBe('x');
    expect(existsSync(join(worktree, 'fail.txt'))).toBe(false);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-3']);
    expect(ofType('session.started').map((e) => e.scope)).toEqual(
      ['A-1', 'A-1', 'A-3'].map((task) => ({ kind: 'task', task })),
    );
    expect(filesIn(commitOf('A-3'))).not.toContain('fail.txt');
  });

  it('waits for the reset after a limit hit and resumes the same session', async () => {
    setupRepo([{ id: 'A-1' }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result, session } = await start({
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(result.exitCode).toBe(0);
    const [wait] = ofType('limit.wait');
    expect(wait).toMatchObject({
      task: 'A-1',
      reason: 'limit-hit',
      until: new Date(resetsAt.getTime() + 60_000).toISOString(),
    });
    expect(clock.now().getTime()).toBeGreaterThanOrEqual(resetsAt.getTime() + 60_000);
    expect(ofType('session.started').map((e) => [e.reason, e.sessionId])).toEqual([
      ['start', null],
      ['limit-resume', 'session-1'],
    ]);
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
  });

  describe('transient session errors', () => {
    const overloaded = {
      outcome: 'error' as const,
      toolCall: null,
      error: 'API Error: overloaded',
    };

    it('waits and resumes the same session after an overloaded error', async () => {
      setupRepo([{ id: 'A-1' }]);
      const { result, session } = await start({
        segments: [overloaded, { edits: { 'one.txt': '1\n' } }],
      });

      expect(result.exitCode).toBe(0);
      expect(ofType('limit.wait')).toMatchObject([
        {
          task: 'A-1',
          reason: 'error-retry',
          until: new Date(START.getTime() + 60_000).toISOString(),
        },
      ]);
      expect(ofType('session.started').map((e) => [e.reason, e.sessionId])).toEqual([
        ['start', null],
        ['error-retry', 'session-1'],
      ]);
      expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
      expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-1']);
    });

    it('refills the retry budget after a healthy segment', async () => {
      setupRepo([{ id: 'A-1' }]);
      const counter = join(dir, 'count');
      const check = `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; [ $n -ge 3 ]`;
      const { result } = await start({
        config: makeConfig({ transientRetries: 1, verify: [{ name: 'check', command: check }] }),
        segments: [overloaded, { edits: { 'a.txt': 'a' } }, overloaded, {}],
      });

      expect(result.exitCode).toBe(0);
      expect(ofType('limit.wait')).toHaveLength(2);
      expect(ofType('session.started').map((e) => e.reason)).toEqual([
        'start',
        'error-retry',
        'verify-fix',
        'error-retry',
      ]);
      expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-1']);
    });

    it('blocks with source error once transientRetries are used up', async () => {
      setupRepo([{ id: 'A-1' }]);
      await start({
        config: makeConfig({ transientRetries: 1 }),
        segments: [overloaded, overloaded],
      });

      expect(ofType('limit.wait')).toHaveLength(1);
      expect(ofType('task.blocked')).toMatchObject([{ task: 'A-1', source: 'error' }]);
    });

    it('blocks a non-transient error at once', async () => {
      setupRepo([{ id: 'A-1' }]);
      await start({
        segments: [{ outcome: 'error', toolCall: null, error: 'TypeError: lorem' }],
      });

      expect(ofType('limit.wait')).toHaveLength(0);
      expect(ofType('task.blocked')).toMatchObject([{ task: 'A-1', source: 'error' }]);
    });

    it('ends the run stopped on a stop request during the wait', async () => {
      setupRepo([{ id: 'A-1' }]);
      const stop = createStopRequest();
      const { result } = await start({
        segments: [overloaded],
        stop,
        reporter: { ...nullReporter, waiting: () => stop.request() },
      });

      expect(result).toMatchObject({ exitCode: 0, reason: 'stopped' });
      expect(ofType('task.blocked')).toHaveLength(0);
    });
  });

  it('runs in the main checkout on the spec branch with "worktree": false', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({
      config: makeConfig({ worktree: false, setup: 'touch setup-ran' }),
      segments: [{ edits: { 'one.txt': '1\n' }, payload: { commitMessage: 'feat: one' } }],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs[0]?.cwd).toBe(repo);
    expect(existsSync(worktree)).toBe(false);
    expect(existsSync(join(repo, 'setup-ran'))).toBe(false);
    expect(git(repo, 'branch', '--show-current').trim()).toBe('specrun/demo');
    expect(subjects()).toEqual(['feat: one (A-1)', 'chore(specrun): demo run log']);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(repo, '.specrun', 'locks', '.checkout.lock'))).toBe(false);
  });

  it('refuses to switch a dirty main checkout', async () => {
    setupRepo([{ id: 'A-1' }]);
    writeFileSync(join(repo, 'mine.txt'), 'uncommitted\n');
    await expect(
      start({ config: makeConfig({ worktree: false }), segments: [] }),
    ).rejects.toMatchObject({ code: 'checkout-dirty' });
    expect(git(repo, 'branch', '--show-current').trim()).toBe('main');
  });

  it('finishes the running task on a stop request and starts no other', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2' }]);
    const stop = createStopRequest();
    const { result, session } = await start({
      segments: [{ edits: { 'one.txt': '1' } }, {}],
      stop,
      reporter: {
        ...nullReporter,
        event: (event) => {
          if (event.t === 'session.started') stop.request();
        },
      },
    });

    expect(result).toEqual({ exitCode: 0, reason: 'stopped' });
    expect(session.inputs).toHaveLength(1);
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-1']);
    expect(ofType('run.finished').map((e) => e.reason)).toEqual(['stopped']);
  });

  it('ends a limit wait at once on a stop request', async () => {
    setupRepo([{ id: 'A-1' }]);
    const stop = createStopRequest();
    const { result, session } = await start({
      probes: [snapshot(10, 80, HOUR)],
      segments: [{}],
      stop,
      reporter: { ...nullReporter, waiting: () => stop.request() },
    });

    expect(result).toEqual({
      exitCode: 0,
      reason: 'stopped',
      message: 'stopped while waiting for limits; A-1 continues on the next run',
    });
    expect(session.inputs).toHaveLength(0);
    expect(clock.now().getTime()).toBeLessThan(START.getTime() + HOUR);
  });

  it('waits before a task while the session window is low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result } = await start({
      probes: [snapshot(10, 80, HOUR), snapshot(90)],
      segments: [{}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toMatchObject([{ reason: 'session-low', task: 'A-1' }]);
    expect(ofType('usage.snapshot').map((e) => e.sessionLeft)).toEqual([10, 90]);
    const waitedUntil = ofType('session.started')[0]?.at;
    expect(waitedUntil).toBe(new Date(START.getTime() + HOUR + 60_000).toISOString());
  });

  it('stops with exit 75 when the weekly window is low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({ probes: [snapshot(90, 2)], segments: [{}] });

    expect(result).toMatchObject({ exitCode: 75, reason: 'paused-weekly' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('run.finished').map((e) => e.reason)).toEqual(['paused-weekly']);
  });

  it('nudges once after a session without a tool call, then blocks (protocol)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { session } = await start({
      segments: [
        { outcome: 'no-call', toolCall: null },
        { outcome: 'no-call', toolCall: null },
      ],
    });

    expect(ofType('session.started').map((e) => e.reason)).toEqual(['start', 'nudge']);
    expect(session.inputs[1]?.prompt).toContain('nothing was recorded');
    expect(ofType('task.blocked')).toMatchObject([{ task: 'A-1', source: 'protocol' }]);
  });

  it('blocks with the agent kind on block_task', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'blocked' }] });
    expect(ofType('task.blocked')).toMatchObject([
      { source: 'agent', kind: 'other', reason: 'cannot do it' },
    ]);
    expect(ofType('task.blocked')[0]).not.toHaveProperty('parkedRef');
  });

  it('undoes an agent commit with a soft reset and records the violation', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ edits: { 'x.txt': 'x' }, commit: 'agent did it' }] });

    expect(ofType('protocol.violation')).toMatchObject([{ task: 'A-1', kind: 'agent-commit' }]);
    expect(subjects()).toEqual(['feat: implement (A-1)', 'chore(specrun): demo run log']);
    expect(filesIn(commitOf('A-1'))).toContain('x.txt');
  });

  it('resumes a task interrupted by an earlier run with crash-resume', async () => {
    setupRepo([{ id: 'A-1' }]);
    const first = await start({
      segments: [{ outcome: 'interrupted', toolCall: null, edits: { 'half.txt': 'half' } }],
    });
    expect(first.result).toEqual({ exitCode: 130, reason: 'interrupted' });
    expect(existsSync(join(worktree, 'half.txt'))).toBe(true);

    const second = await start({ segments: [{}] });
    expect(second.result.exitCode).toBe(0);
    const input = second.session.inputs[0];
    expect(input?.resumeSessionId).toBe('session-1');
    expect(input?.previous?.costUsd).toBe(0.1);
    expect(input?.prompt).toContain('was interrupted');
    const started = ofType('session.started').at(-1);
    expect(started).toMatchObject({ reason: 'crash-resume', segment: 1, attempt: 1 });
    expect(filesIn(commitOf('A-1'))).toContain('half.txt');
  });

  it('runs every phase without stopping, the lowest phase first', async () => {
    setupRepo([{ id: 'B-1', phase: 2 }, { id: 'A-1' }]);
    const { result } = await start({ segments: [{}, {}] });
    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-1', 'B-1']);
  });

  it('runs a later phase while the earlier one waits for a blocked task', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }, { id: 'B-1', phase: 2 }]);
    const { result } = await start({ segments: [{ outcome: 'blocked' }, {}] });
    expect(result).toMatchObject({
      reason: 'done',
      message: 'nothing runnable: A-2 wait for blocked tasks',
    });
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['B-1']);
  });

  it('records budget.exceeded when a task goes over its size', async () => {
    setupRepo([{ id: 'A-1', size: 'S' }]);
    await start({ segments: [{ stats: { turns: 30, costUsd: 0.2 } }] });
    expect(ofType('budget.exceeded')).toMatchObject([
      { task: 'A-1', size: 'S', turns: 30, costUsd: 0.2, limit: { turns: 25, usd: 0.6 } },
    ]);
  });

  it('refuses a lock held by a live pid and takes over a stale one', async () => {
    setupRepo([{ id: 'A-1' }]);
    const lock = join(repo, '.specrun', 'locks', 'demo.lock');
    mkdirSync(join(repo, '.specrun', 'locks'), { recursive: true });
    writeFileSync(lock, '4242\n');

    await expect(start({ segments: [{}], pid: 1000, isAlive: () => true })).rejects.toMatchObject({
      code: 'locked',
    });
    const { result } = await start({ segments: [{}], pid: 1000, isAlive: () => false });
    expect(result.exitCode).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });

  it('runs only the filtered task and fails on a task that is not runnable', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }, { id: 'A-3' }]);
    const failed = await start({ segments: [], options: { taskFilter: 'A-2' } });
    expect(failed.result).toEqual({
      exitCode: 1,
      reason: 'failed',
      message: 'Task A-2 is not runnable: todo, waits for A-1',
    });

    const { result } = await start({ segments: [{}], options: { taskFilter: 'A-3' } });
    expect(result.reason).toBe('done');
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-3']);
  });

  it('ends with run.finished failed and exit 1 when a dependency throws', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result } = await start({
      segments: [{}],
      probeUsage: () => Promise.reject(new Error('probe exploded')),
    });
    expect(result).toEqual({ exitCode: 1, reason: 'failed', message: 'probe exploded' });
    expect(ofType('run.finished')).toMatchObject([{ reason: 'failed', message: 'probe exploded' }]);
    expect(existsSync(join(repo, '.specrun', 'locks', 'demo.lock'))).toBe(false);
  });

  it('exits 130 when aborted during a wait', async () => {
    setupRepo([{ id: 'A-1' }]);
    const controller = new AbortController();
    const { result, session } = await start({
      segments: [{}],
      controller,
      probeUsage: () => {
        controller.abort();
        return Promise.resolve(snapshot(5));
      },
    });
    expect(result).toEqual({ exitCode: 130, reason: 'interrupted' });
    expect(session.inputs).toHaveLength(0);
    expect(subjects()).toEqual(['chore(specrun): demo run log']);
  });
});

describe('runSpec with several accounts', () => {
  const LIMITS = { sessionMinLeft: 15, weeklyMinLeft: 5 };

  /** `snapshots` are returned in order, then the last one again. */
  function account(name: string, snapshots: UsageSnapshot[] = []): RunAccount {
    const queue = [...snapshots];
    return {
      name,
      limits: LIMITS,
      env: { CLAUDE_CODE_OAUTH_TOKEN: `lorem-token-${name}` },
      probe: () => Promise.resolve(queue.length > 1 ? (queue.shift() ?? null) : (queue[0] ?? null)),
    };
  }

  const accountsOf = (t: EventType): (string | undefined)[] =>
    events()
      .filter((e) => e.t === t)
      .map((e) => ('account' in e ? e.account : undefined));

  const usageStore = (): UsageStore =>
    createUsageStore({ homedir: () => dir, now: () => clock.now(), onWarning: () => undefined });

  it('skips a priority account the usage store knows is out for the week, without probing it', async () => {
    setupRepo([{ id: 'A-1' }]);
    const store = usageStore();
    // Read an hour ago by another command: older than a probe stays valid, but weekly-low.
    store.recordSnapshot('p', {
      ...snapshot(90, 2, 2 * HOUR),
      at: new Date(START.getTime() - HOUR),
    });
    let probed = 0;
    const priority: RunAccount = {
      ...account('p'),
      probe: () => {
        probed += 1;
        return Promise.resolve(snapshot(90));
      },
    };
    const { result, session } = await start({
      accounts: [priority, account('f', [snapshot(90)])],
      usageStore: store,
      segments: [{}],
    });

    expect(result.exitCode).toBe(0);
    expect(probed).toBe(0);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token-f' });
    expect(ofType('account.switched')).toMatchObject([
      { from: 'p', to: 'f', reason: 'weekly-low' },
    ]);
    // The stored reading is logged once, so the log shows what the switch was based on.
    expect(accountsOf('usage.snapshot')).toEqual(['p', 'f']);
    expect(store.read().get('f')?.snapshot?.session?.leftPercent).toBe(90);
  });

  it('records a limit hit in the usage store for other commands', async () => {
    setupRepo([{ id: 'A-1' }]);
    const store = usageStore();
    const resetsAt = new Date(START.getTime() + HOUR);
    await start({
      accounts: [account('p', [snapshot(90)]), account('f', [snapshot(90)])],
      options: { burn: true },
      usageStore: store,
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(store.read().get('p')?.blockedUntil).toEqual(new Date(resetsAt.getTime() + 60_000));
  });

  it('waits for an account another run found blocked instead of hitting the limit again', async () => {
    setupRepo([{ id: 'A-1' }]);
    const store = usageStore();
    const until = new Date(START.getTime() + HOUR);
    store.recordBlock('p', until);
    const { result } = await start({
      accounts: [account('p', [snapshot(90)])],
      usageStore: store,
      segments: [{}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toMatchObject([
      { account: 'p', reason: 'limit-hit', until: until.toISOString() },
    ]);
  });

  it('runs on the fallback when the priority account is weekly-low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({
      accounts: [account('p', [snapshot(90, 2)]), account('f', [snapshot(90)])],
      segments: [{}],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token-f' });
    expect(ofType('account.switched')).toMatchObject([
      { task: 'A-1', from: 'p', to: 'f', reason: 'weekly-low' },
    ]);
    expect(accountsOf('session.started')).toEqual(['f']);
    expect(accountsOf('session.finished')).toEqual(['f']);
    expect(accountsOf('usage.snapshot')).toEqual(['p', 'f']);
  });

  it('waits for the priority account without burn when its session window is low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({
      accounts: [
        account('p', [snapshot(10, 80, HOUR), snapshot(90)]),
        account('f', [snapshot(90)]),
      ],
      segments: [{}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toMatchObject([
      { task: 'A-1', account: 'p', reason: 'session-low' },
    ]);
    expect(ofType('account.switched')).toEqual([]);
    expect(accountsOf('session.started')).toEqual(['p']);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token-p' });
  });

  it('runs on the fallback with burn when the priority session window is low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({
      accounts: [account('p', [snapshot(10)]), account('f', [snapshot(90)])],
      options: { burn: true },
      segments: [{}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toEqual([]);
    expect(ofType('account.switched')).toMatchObject([
      { from: 'p', to: 'f', reason: 'session-low' },
    ]);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token-f' });
  });

  it('resumes the same session on the fallback after a limit hit with burn', async () => {
    setupRepo([{ id: 'A-1' }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result, session } = await start({
      accounts: [account('p', [snapshot(90)]), account('f', [snapshot(90)])],
      options: { burn: true },
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toEqual([]);
    expect(clock.now().getTime()).toBeLessThan(resetsAt.getTime());
    expect(ofType('session.started').map((e) => [e.reason, e.sessionId, e.account])).toEqual([
      ['start', null, 'p'],
      ['limit-resume', 'session-1', 'f'],
    ]);
    expect(ofType('account.switched')).toMatchObject([{ from: 'p', to: 'f', reason: 'limit-hit' }]);
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
    expect(session.inputs[1]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'lorem-token-f' });
  });

  it('waits for the reset and resumes on the same account after a limit hit without burn', async () => {
    setupRepo([{ id: 'A-1' }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result } = await start({
      accounts: [account('p', [snapshot(90)]), account('f', [snapshot(90)])],
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('limit.wait')).toMatchObject([
      {
        account: 'p',
        reason: 'limit-hit',
        until: new Date(resetsAt.getTime() + 60_000).toISOString(),
      },
    ]);
    expect(ofType('session.started').map((e) => [e.reason, e.sessionId, e.account])).toEqual([
      ['start', null, 'p'],
      ['limit-resume', 'session-1', 'p'],
    ]);
    expect(ofType('account.switched')).toEqual([]);
  });

  it('keeps the next task on the fallback while the priority account is blocked', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result } = await start({
      // The fallback's snapshot ages out during the run; the priority one recovers after the wait.
      accounts: [account('p', [snapshot(90), snapshot(90)]), account('f', [snapshot(90)])],
      options: { burn: true },
      segments: [
        { outcome: 'limit', toolCall: null, limitResetsAt: resetsAt, edits: { 'one.txt': '1' } },
        {},
        { edits: { 'two.txt': '2' } },
      ],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('session.started').map((e) => [eventTask(e), e.account])).toEqual([
      ['A-1', 'p'],
      ['A-1', 'f'],
      ['A-2', 'f'],
    ]);
    // p is still blocked when A-2 starts, so the run stays on f: no switch back yet.
    expect(ofType('account.switched').map((e) => [e.task, e.from, e.to, e.reason])).toEqual([
      ['A-1', 'p', 'f', 'limit-hit'],
    ]);
  });

  it('goes back to the priority account with reason priority after a task on the fallback', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const { result } = await start({
      // p is session-low at first; its next probe (after the snapshot went stale) is fine again.
      accounts: [account('p', [snapshot(10), snapshot(90)]), account('f', [snapshot(90)])],
      options: { burn: true },
      segments: [{ edits: { 'one.txt': '1' } }, { edits: { 'two.txt': '2' } }],
      reporter: {
        ...nullReporter,
        // Age the snapshots so the next task's pause check probes again.
        event: (event) => {
          if (event.t === 'session.finished') clock.advance(SNAPSHOT_MAX_AGE_MS + 1);
        },
      },
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('session.started').map((e) => [eventTask(e), e.account])).toEqual([
      ['A-1', 'f'],
      ['A-2', 'p'],
    ]);
    expect(ofType('account.switched').map((e) => [e.task, e.from, e.to, e.reason])).toEqual([
      ['A-1', 'p', 'f', 'session-low'],
      ['A-2', 'f', 'p', 'priority'],
    ]);
  });

  it('stops with exit 75 when every account is weekly-low', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { result, session } = await start({
      accounts: [account('p', [snapshot(90, 2)]), account('f', [snapshot(90, 1)])],
      segments: [{}],
    });

    expect(result).toEqual({
      exitCode: 75,
      reason: 'paused-weekly',
      message: 'weekly usage left below the minimum on every account',
    });
    expect(session.inputs).toHaveLength(0);
  });

  it('warns once per failing account', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const logs: string[] = [];
    await start({
      accounts: [account('p'), account('f', [snapshot(90)])],
      segments: [{ edits: { 'one.txt': '1' } }, { edits: { 'two.txt': '2' } }],
      reporter: { ...nullReporter, log: (_level, message) => void logs.push(message) },
    });

    expect(logs).toEqual(['usage probe failed for p — running without limit data']);
  });
});

describe('runSpec with the implicit account', () => {
  it('writes account default on every account-carrying event', async () => {
    setupRepo([{ id: 'A-1' }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    await start({
      probes: [snapshot(90)],
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    const carrying = events().filter((e) =>
      ['session.started', 'session.finished', 'usage.snapshot', 'limit.wait'].includes(e.t),
    );
    expect(new Set(carrying.map((e) => e.t)).size).toBe(4);
    expect(carrying.every((e) => 'account' in e && e.account === 'default')).toBe(true);
    expect(ofType('account.switched')).toEqual([]);
  });
});

describe('runSpec with a config change (SRD-41)', () => {
  const CHECK = { name: 'check', command: 'true' };

  /** The config as specrun.config.json text; `transcriptsDir` keeps transcripts in the temp dir. */
  const configText = (overrides: Record<string, unknown> = {}): string =>
    `${JSON.stringify({ verify: [CHECK], transcriptsDir: join(dir, 'transcripts'), ...overrides })}\n`;

  /** The repo with its committed config, which is also the config the run starts with. */
  function setupWithConfig(tasks: TaskDef[], overrides: Record<string, unknown> = {}): Config {
    writeFileSync(join(repo, 'specrun.config.json'), configText(overrides));
    setupRepo(tasks);
    return makeConfig(overrides);
  }

  const stepsOf = (task: string): string[][] =>
    ofType('verify.finished')
      .filter((e) => e.task === task)
      .map((e) => e.steps.map((step) => step.name));

  it('verifies with the new steps, commits the config on its own and cherry-picks it', async () => {
    const config = setupWithConfig([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const changed = configText({ verify: [CHECK, { name: 'lint', command: 'echo lint' }] });
    const { result } = await start({
      config,
      segments: [{ edits: { 'specrun.config.json': changed, 'one.txt': '1' } }, {}],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(stepsOf('A-1')).toEqual([['check', 'lint']]);
    expect(stepsOf('A-2')).toEqual([['check', 'lint']]);
    expect(subjects()).toEqual([
      'chore(specrun): update specrun.config.json (A-1)',
      'feat: implement (A-1)',
      'feat: implement (A-2)',
      'chore(specrun): demo run log',
    ]);
    const [committed] = ofType('config.committed');
    expect(committed).toMatchObject({
      task: 'A-1',
      addedSteps: ['lint'],
      removedSteps: [],
      propagation: { status: 'picked', branch: 'main' },
    });
    expect(filesIn(committed?.commit ?? '')).toEqual(['specrun.config.json']);
    expect(filesIn(commitOf('A-1'))).not.toContain('specrun.config.json');
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe(
      'chore(specrun): update specrun.config.json (A-1)',
    );
    expect(readFileSync(join(repo, 'specrun.config.json'), 'utf8')).toBe(changed);
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(ofType('task.completed')[0]?.payload.deviations).toEqual([]);
  });

  it('records a deviation when the change removes a verify step', async () => {
    const extra = { name: 'extra', command: 'true' };
    const config = setupWithConfig([{ id: 'A-1' }], { verify: [CHECK, extra] });
    await start({
      config,
      segments: [{ edits: { 'specrun.config.json': configText(), 'one.txt': '1' } }],
    });

    expect(stepsOf('A-1')).toEqual([['check']]);
    expect(ofType('task.completed')[0]?.payload.deviations).toEqual([
      expect.objectContaining({ kind: 'scope', what: expect.stringContaining('extra') }),
    ]);
    expect(ofType('config.committed')[0]?.removedSteps).toEqual(['extra']);
  });

  it('gives an invalid config back to the agent like a red verify round', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const { result, session } = await start({
      config,
      segments: [
        { edits: { 'specrun.config.json': '{ verify: ' } },
        { edits: { 'specrun.config.json': configText({ maxTurns: 99 }) } },
      ],
    });

    expect(result.exitCode).toBe(0);
    expect(session.inputs[1]?.prompt).toContain(
      'specrun.config.json in the worktree is not a valid',
    );
    expect(ofType('verify.finished').map((e) => [e.round, e.ok])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(stepsOf('A-1')[0]).toEqual(['config']);
    expect(ofType('config.committed')[0]?.otherKeys).toEqual(['maxTurns']);
  });

  it('runs a changed setup before the verify steps', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    await start({
      config,
      segments: [{ edits: { 'specrun.config.json': configText({ setup: 'echo setup' }) } }],
    });

    expect(stepsOf('A-1')).toEqual([['setup', 'check']]);
    expect(ofType('config.committed')[0]?.setupChanged).toBe(true);
  });

  it('leaves an uncommitted config in the main checkout alone and warns', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const mine = configText({ maxTurns: 7 });
    writeFileSync(join(repo, 'specrun.config.json'), mine);
    const warnings: string[] = [];
    await start({
      config,
      reporter: {
        ...nullReporter,
        log: (level, message) => void (level === 'warn' && warnings.push(message)),
      },
      segments: [{ edits: { 'specrun.config.json': configText({ maxTurns: 99 }) } }],
    });

    expect(ofType('config.committed')[0]?.propagation).toEqual({
      status: 'skipped',
      reason: 'specrun.config.json has uncommitted changes in the main checkout',
    });
    expect(readFileSync(join(repo, 'specrun.config.json'), 'utf8')).toBe(mine);
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
    expect(warnings.some((w) => w.includes('cherry-pick'))).toBe(true);
  });

  it('parks the change of a blocked task and goes on with the committed config', async () => {
    const config = setupWithConfig([{ id: 'A-1' }, { id: 'A-2' }], { verifyFixRounds: 0 });
    const failing = configText({
      verifyFixRounds: 0,
      verify: [CHECK, { name: 'fails', command: 'false' }],
    });
    await start({
      config,
      segments: [{ edits: { 'specrun.config.json': failing } }, { edits: { 'two.txt': '2' } }],
    });

    expect(stepsOf('A-1')).toEqual([['check', 'fails']]);
    expect(stepsOf('A-2')).toEqual([['check']]);
    expect(ofType('task.blocked').map((e) => e.task)).toEqual(['A-1']);
    expect(ofType('config.committed')).toEqual([]);
    expect(git(repo, 'show', 'refs/specrun/parked/demo/A-1:specrun.config.json')).toBe(failing);
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
  });
});

describe('runSpec with a config edit of a newer specrun build (SRD-44)', () => {
  const CHECK = { name: 'check', command: 'true' };
  const accepts: WorktreeConfigValidator = () => Promise.resolve({ kind: 'valid' });

  const configText = (overrides: Record<string, unknown> = {}): string =>
    `${JSON.stringify({ verify: [CHECK], transcriptsDir: join(dir, 'transcripts'), ...overrides })}\n`;

  function setupWithConfig(tasks: TaskDef[]): Config {
    writeFileSync(join(repo, 'specrun.config.json'), configText());
    setupRepo(tasks);
    return makeConfig();
  }

  it('commits keys only the worktree build knows with the task, without a config commit', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const logs: string[] = [];
    const { result } = await start({
      config,
      validateWorktreeConfig: accepts,
      reporter: { ...nullReporter, log: (_level, message) => void logs.push(message) },
      segments: [{ edits: { 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) } }],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true]);
    expect(ofType('config.committed')).toEqual([]);
    expect(filesIn(commitOf('A-1'))).toContain('specrun.config.json');
    expect(logs).toContain(
      'A-1 sets specrun.config.json keys this specrun build ignores: reviewDir',
    );
  });

  it('adopts the known keys but keeps the commit out of the main checkout', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    await start({
      config,
      validateWorktreeConfig: accepts,
      segments: [
        {
          edits: { 'specrun.config.json': configText({ reviewDir: 'docs/reviews', maxTurns: 99 }) },
        },
      ],
    });

    expect(ofType('config.committed')[0]).toMatchObject({
      otherKeys: ['maxTurns'],
      propagation: { status: 'skipped', reason: expect.stringContaining('(reviewDir)') },
    });
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
  });

  it("gives the worktree build's problems to the agent", async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const rejectsOnce: WorktreeConfigValidator = vi
      .fn<WorktreeConfigValidator>()
      .mockResolvedValueOnce({ kind: 'invalid', problems: ['reviewDir: expected a string'] })
      .mockResolvedValue({ kind: 'valid' });
    const { session } = await start({
      config,
      validateWorktreeConfig: rejectsOnce,
      segments: [
        { edits: { 'specrun.config.json': configText({ reviewDir: 7 }) } },
        { edits: { 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) } },
      ],
    });

    expect(session.inputs[1]?.prompt).toContain('reviewDir: expected a string');
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([false, true]);
  });

  it('rejects unknown keys when the worktree build has no say', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const { session } = await start({
      config,
      validateWorktreeConfig: () => Promise.resolve({ kind: 'unavailable' }),
      segments: [
        { edits: { 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) } },
        { edits: { 'specrun.config.json': configText() } },
      ],
    });

    expect(session.inputs[1]?.prompt).toContain('Unrecognized key');
  });
});

describe('runSpec with parked work (RBD-3 … RBD-9)', () => {
  const REF = 'refs/specrun/parked/demo/A-1';

  const refExists = (ref: string): boolean => {
    try {
      git(repo, 'rev-parse', '--verify', '--quiet', ref);
      return true;
    } catch {
      return false;
    }
  };

  function capture(): { logs: string[]; reporter: RunReporter } {
    const logs: string[] = [];
    return {
      logs,
      reporter: { ...nullReporter, log: (_level, message) => void logs.push(message) },
    };
  }

  /** A-1 is blocked by verify with a.txt parked: `ok.txt` is missing in the worktree. */
  async function blockOnVerify(): Promise<void> {
    setupRepo([{ id: 'A-1' }]);
    await start({
      config: makeConfig({
        verifyFixRounds: 0,
        verify: [{ name: 'check', command: 'test -f ok.txt' }],
      }),
      segments: [{ edits: { 'a.txt': 'a' }, payload: { commitMessage: 'feat: lorem' } }],
    });
    expect(ofType('task.blocked')).toMatchObject([
      { task: 'A-1', source: 'verify', parkedRef: REF },
    ]);
  }

  /** A-1 blocked by verify, A-2 committed: both added shared.txt, so restoring A-1 conflicts. */
  async function blockWithConflict(): Promise<void> {
    setupRepo([{ id: 'A-1' }, { id: 'A-2' }]);
    await start({
      config: makeConfig({
        verifyFixRounds: 0,
        verify: [{ name: 'check', command: 'test ! -f fail.txt' }],
      }),
      segments: [
        { edits: { 'fail.txt': 'x', 'shared.txt': 'lorem\n' } },
        { edits: { 'shared.txt': 'ipsum\n' } },
      ],
    });
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-2']);
  }

  it('re-verifies a verify-blocked task in a plain run and commits it without a session', async () => {
    await blockOnVerify();
    writeFileSync(join(worktree, 'ok.txt'), 'ok');
    git(worktree, 'add', 'ok.txt');
    git(worktree, 'commit', '-q', '-m', 'chore: dolor');
    const { logs, reporter } = capture();
    const { result, session } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test -f ok.txt' }] }),
      segments: [],
      reporter,
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('session.started')).toHaveLength(1);
    expect(ofType('task.restored')).toMatchObject([
      { task: 'A-1', parkedRef: REF, mode: 'verify', conflicts: [] },
    ]);
    const commit = commitOf('A-1');
    expect(git(repo, 'log', '-1', '--format=%s', commit).trim()).toBe('feat: lorem (A-1)');
    expect(git(repo, 'log', '-1', '--format=%B', commit)).toContain('Specrun-Session: session-1');
    expect(filesIn(commit)).toContain('a.txt');
    expect(refExists(REF)).toBe(false);
    expect(logs).toContain('↻ A-1 restoring parked work (verify) → verify');
    expect(logs).toContain(`✓ A-1 verify green → committed ${commit.slice(0, 7)}`);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('keeps the earlier verify log when a re-verify continues the round, named by the tree', async () => {
    await blockOnVerify();
    const [first] = ofType('verify.finished');
    await start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test -f ok.txt' }] }),
      segments: [],
    });

    const [, second] = ofType('verify.finished');
    expect(first?.round).toBe(0);
    expect(second?.round).toBe(1);
    expect(first?.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(second?.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(first?.log).toMatch(new RegExp(`A-1-verify-0-${first?.tree?.slice(0, 7)}\\.log$`));
    expect(second?.log).toMatch(new RegExp(`A-1-verify-1-${second?.tree?.slice(0, 7)}\\.log$`));
    expect(existsSync(first?.log ?? '')).toBe(true);
    expect(existsSync(second?.log ?? '')).toBe(true);
  });

  it('blocks a re-verify that is still red again at once and parks the work again', async () => {
    await blockOnVerify();
    const { logs, reporter } = capture();
    const { result, session } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test -f ok.txt' }] }),
      segments: [],
      reporter,
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('session.started')).toHaveLength(1);
    const again = ofType('task.blocked')[1];
    expect(again).toMatchObject({ task: 'A-1', source: 'verify', parkedRef: REF });
    expect(again?.reason).toMatch(/^verify step "check" still failing on re-verify; log: .+/);
    expect(git(repo, 'show', `${REF}:a.txt`)).toBe('a');
    expect(existsSync(join(worktree, 'a.txt'))).toBe(false);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(logs).toContain('✗ A-1 verify still red (check); parked again');
    // The worktree path may be the temp dir's real path (macOS: /private/var).
    expect(logs).toContainEqual(
      expect.stringMatching(
        /^fix the environment and run again, or --retry-blocked to let the agent fix it \(verify runs in .*\/\.specrun\/worktrees\/demo on specrun\/demo\)$/,
      ),
    );
  });

  it('leaves an agent-blocked task alone in a plain run', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'blocked', edits: { 'a.txt': 'a' } }] });
    const { result, session } = await start({ segments: [] });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('task.restored')).toEqual([]);
    expect(ofType('task.blocked')).toHaveLength(1);
    expect(git(repo, 'show', `${REF}:a.txt`)).toBe('a');
  });

  it('names the flag only for a task that waits for --retry-blocked', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    await start({ segments: [{ outcome: 'blocked', edits: { 'a.txt': 'a' } }] });
    const { result } = await start({ segments: [], options: { taskFilter: 'A-1' } });
    expect(result).toEqual({
      exitCode: 1,
      reason: 'failed',
      message: 'Task A-1 is not runnable: blocked (use --retry-blocked)',
    });
  });

  it('restores the work and continues the logged session with --retry-blocked', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'blocked', edits: { 'a.txt': 'a' } }] });
    let restored = false;
    const { result, session } = await start({
      options: { retryBlocked: true },
      segments: [
        {
          inspect: (cwd) => (restored = existsSync(join(cwd, 'a.txt'))),
          edits: { 'b.txt': 'b' },
        },
      ],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(restored).toBe(true);
    expect(ofType('task.restored')).toMatchObject([
      { task: 'A-1', parkedRef: REF, mode: 'session', conflicts: [] },
    ]);
    expect(ofType('session.started').at(-1)).toMatchObject({
      reason: 'block-retry',
      sessionId: 'session-1',
      segment: 1,
      attempt: 1,
    });
    const input = session.inputs[0];
    expect(input?.resumeSessionId).toBe('session-1');
    expect(input?.prompt).toContain('blocked (source: agent): cannot do it');
    expect(input?.prompt).toContain('Re-read the task brief');
    expect(filesIn(commitOf('A-1'))).toEqual(expect.arrayContaining(['a.txt', 'b.txt']));
    expect(refExists(REF)).toBe(false);
  });

  it('says nothing was parked when --retry-blocked finds no parked ref', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'blocked' }] });
    const { result, session } = await start({
      options: { retryBlocked: true },
      segments: [{ edits: { 'b.txt': 'b' } }],
    });

    expect(result.exitCode).toBe(0);
    expect(ofType('task.restored')).toEqual([]);
    expect(session.inputs[0]?.prompt).toContain('Nothing was parked');
  });

  it('gives a verify block that stays red fix rounds in the resumed session with --retry-blocked', async () => {
    await blockOnVerify();
    const { result, session } = await start({
      config: makeConfig({
        verifyFixRounds: 1,
        verify: [{ name: 'check', command: 'test -f ok.txt' }],
      }),
      options: { retryBlocked: true },
      segments: [{ edits: { 'ok.txt': 'ok' } }],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(ofType('task.restored')).toMatchObject([{ mode: 'verify' }]);
    expect(ofType('session.started').map((e) => [e.reason, e.sessionId, e.attempt])).toEqual([
      ['start', null, 1],
      ['verify-fix', 'session-1', 1],
    ]);
    expect(session.inputs[0]?.prompt).toContain('fix round 1 of 1');
    expect(filesIn(commitOf('A-1'))).toEqual(expect.arrayContaining(['a.txt', 'ok.txt']));
  });

  it('blocks again with the conflict when the parked work clashes with HEAD in a plain run', async () => {
    await blockWithConflict();
    const { logs, reporter } = capture();
    const { session } = await start({ segments: [], reporter });

    expect(session.inputs).toHaveLength(0);
    expect(ofType('task.restored')).toEqual([]);
    expect(ofType('task.blocked').at(-1)).toMatchObject({
      task: 'A-1',
      source: 'verify',
      parkedRef: REF,
      reason: 'parked work conflicts with HEAD (shared.txt)',
    });
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('ipsum\n');
    expect(git(repo, 'show', `${REF}:shared.txt`)).toBe('lorem\n');
    expect(logs.some((m) => m.includes('resolve by hand, --retry-blocked'))).toBe(true);
  });

  it('hands the conflicting files to the session with --retry-blocked', async () => {
    await blockWithConflict();
    let markers = false;
    const { result, session } = await start({
      options: { retryBlocked: true },
      segments: [
        {
          inspect: (cwd) =>
            (markers = readFileSync(join(cwd, 'shared.txt'), 'utf8').includes('<<<<<<<')),
          edits: { 'shared.txt': 'lorem ipsum\n' },
        },
      ],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(markers).toBe(true);
    expect(ofType('task.restored')).toMatchObject([{ mode: 'session', conflicts: ['shared.txt'] }]);
    expect(ofType('session.started').at(-1)).toMatchObject({ reason: 'block-retry' });
    const prompt = session.inputs[0]?.prompt ?? '';
    expect(prompt).toContain('shared.txt');
    expect(prompt).toContain('Resolve the conflict markers');
    // The session resolves the conflict first; verify only runs after it.
    expect(ofType('verify.finished').filter((e) => e.task === 'A-1')).toHaveLength(2);
    expect(filesIn(commitOf('A-1'))).toContain('shared.txt');
  });

  it('resumes the logged session with the conflicts after an interrupt right after a restore', async () => {
    await blockWithConflict();
    const crashed = await start({
      options: { retryBlocked: true },
      segments: [],
      reporter: {
        ...nullReporter,
        event: (event) => {
          if (event.t === 'task.restored') throw new Error('lorem crash');
        },
      },
    });
    expect(crashed.result.reason).toBe('failed');
    expect(ofType('task.restored')).toMatchObject([{ conflicts: ['shared.txt'] }]);

    const { result, session } = await start({
      segments: [{ edits: { 'shared.txt': 'lorem ipsum\n', 'fail.txt': '' } }],
      config: makeConfig({ verify: [{ name: 'check', command: 'true' }] }),
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    const input = session.inputs[0];
    expect(input?.resumeSessionId).toBe('session-1');
    expect(input?.prompt).toContain('was interrupted');
    expect(input?.prompt).toContain('shared.txt');
    expect(input?.prompt).toContain('Resolve the conflict markers');
    expect(ofType('session.started').at(-1)).toMatchObject({
      reason: 'crash-resume',
      sessionId: 'session-1',
      segment: 1,
      attempt: 1,
    });
    expect(filesIn(commitOf('A-1'))).toContain('shared.txt');
  });

  it('verifies a task interrupted after complete_task without a session, then commits', async () => {
    setupRepo([{ id: 'A-1' }]);
    const first = await start({
      segments: [{ edits: { 'a.txt': 'a' } }],
      reporter: {
        ...nullReporter,
        event: (event) => {
          if (event.t === 'task.completed') throw new Error('lorem crash');
        },
      },
    });
    expect(first.result.reason).toBe('failed');
    expect(existsSync(join(worktree, 'a.txt'))).toBe(true);

    const { logs, reporter } = capture();
    const { result, session } = await start({ segments: [], reporter });
    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('session.started')).toHaveLength(1);
    expect(ofType('task.restored')).toEqual([]);
    expect(logs).toContain('↻ A-1 interrupted after complete_task → verify');
    expect(filesIn(commitOf('A-1'))).toContain('a.txt');
  });

  it('ends the run interrupted on an abort while waiting to verify, then verifies without a session (CTD-10)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const lockFile = verifyLockFile(join(dir, 'home'));
    mkdirSync(join(dir, 'home', '.specrun', 'locks'), { recursive: true });
    writeFileSync(lockFile, '4242\n');
    const verifyLock = createVerifyLock({ file: lockFile, pid: 4243, isAlive: () => true, clock });
    const controller = new AbortController();
    const phases: string[] = [];
    const first = await start({
      segments: [{ edits: { 'a.txt': 'a' } }],
      verifyLock,
      controller,
      reporter: {
        ...nullReporter,
        phase: (phase) => {
          phases.push(phase.kind);
          if (phase.kind === 'verify-wait') {
            expect(phase).toEqual({ kind: 'verify-wait', task: 'A-1', pid: 4242 });
            controller.abort();
          }
        },
      },
    });
    expect(first.result).toEqual({ exitCode: 130, reason: 'interrupted' });
    expect(phases).toContain('verify-wait');
    expect(phases).not.toContain('verify');
    expect(ofType('verify.finished')).toEqual([]);
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(readFileSync(lockFile, 'utf8')).toBe('4242\n');

    rmSync(lockFile);
    const { result, session } = await start({ segments: [], verifyLock });
    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('session.started')).toHaveLength(1);
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true]);
    expect(filesIn(commitOf('A-1'))).toContain('a.txt');
    expect(existsSync(lockFile)).toBe(false);
  });
});
