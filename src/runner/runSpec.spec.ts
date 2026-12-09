import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import { createTestDriver, implicitAccount } from '../../test/fakes/fakeDriver.js';
import { createFakeSession, type FakeSegment } from '../../test/fakes/fakeSession.js';
import { ANALYZER_VERSION } from '../analytics/metricsSchema.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import type { EventOf, EventType, SpecrunEvent } from '../events/eventSchema.js';
import { readEvents } from '../events/eventStore.js';
import { eventTask } from '../events/taskState.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { nullReporter, type RunReporter } from './reporter.js';
import { runSpec, type RunSpecOptions } from './runSpec.js';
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
  controller?: AbortController;
  reporter?: RunReporter;
  stop?: StopRequest;
}

async function start(h: Harness) {
  const session = createFakeSession(h.segments, { gitEnv: env });
  const probes = [...(h.probes ?? [])];
  const config = h.config ?? makeConfig();
  const implicit = implicitAccount(
    h.probeUsage ?? (() => Promise.resolve(probes.shift() ?? null)),
    { sessionMinLeft: config.limits.sessionMinLeft, weeklyMinLeft: config.limits.weeklyMinLeft },
  );
  const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });
  const reporter = h.reporter ?? nullReporter;
  const signal = (h.controller ?? new AbortController()).signal;
  const driver = createTestDriver({
    repoRoot: repo,
    clock,
    session,
    accounts: [implicit],
    reporter,
    signal,
    run,
    ...(h.stop === undefined ? {} : { stop: h.stop }),
  });
  const result = await runSpec(
    { spec: 'demo', base: 'main', retryBlocked: false, workspace: 'own', ...h.options },
    {
      repoRoot: repo,
      config,
      driver,
      run,
      clock,
      reporter,
      signal,
      ...(h.stop === undefined ? {} : { stop: h.stop }),
      version: '0.0.0-test',
      ...(h.pid === undefined ? {} : { pid: h.pid }),
      ...(h.isAlive === undefined ? {} : { isAlive: h.isAlive }),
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

  it('resumes the task to a commit after a limit wait', async () => {
    setupRepo([{ id: 'A-1' }]);
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result } = await start({
      segments: [
        { outcome: 'limit', toolCall: null, limitResetsAt: resetsAt },
        { edits: { 'one.txt': '1\n' } },
      ],
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(ofType('limit.wait')).toMatchObject([{ task: 'A-1', reason: 'limit-hit' }]);
    expect(ofType('session.started').map((e) => e.reason)).toEqual(['start', 'limit-resume']);
    expect(filesIn(commitOf('A-1'))).toContain('one.txt');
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

  it('blocks with the agent kind on block_task', async () => {
    setupRepo([{ id: 'A-1' }]);
    await start({ segments: [{ outcome: 'blocked' }] });
    expect(ofType('task.blocked')).toMatchObject([
      { source: 'agent', kind: 'other', reason: 'cannot do it' },
    ]);
    expect(ofType('task.blocked')[0]).not.toHaveProperty('parkedRef');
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

  it('tells how to go on when a re-verify in a plain run stays red', async () => {
    await blockOnVerify();
    const { logs, reporter } = capture();
    const { result, session } = await start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test -f ok.txt' }] }),
      segments: [],
      reporter,
    });

    expect(result).toEqual({ exitCode: 0, reason: 'done' });
    expect(session.inputs).toHaveLength(0);
    expect(ofType('task.blocked').map((e) => e.source)).toEqual(['verify', 'verify']);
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
});
