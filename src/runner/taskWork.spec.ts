import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import type {
  CompleteTaskPayload,
  EventOf,
  EventType,
  SpecrunEvent,
} from '../events/eventSchema.js';
import {
  createEventStore,
  EVENTS_FILE,
  readEvents,
  type EventStore,
} from '../events/eventStore.js';
import { deriveState, type TaskCompletion } from '../events/taskState.js';
import { createGit } from '../git/git.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE } from '../progress/renderProgress.js';
import { loadSpec, type LoadedSpec } from '../spec/loadSpec.js';
import type { SpecTask } from '../spec/specSchema.js';
import { createVerifyLock, verifyLockFile, type VerifyLock } from '../verify/verifyLock.js';
import { nullReporter, type RunPhase } from './reporter.js';
import type { WorktreeConfigValidator } from './selfHosted.js';
import { createTaskWork, type TaskWork } from './taskWork.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const START = new Date('2026-11-09T10:00:00.000Z');
const CHECK = { name: 'check', command: 'true' };
const REF = 'refs/specrun/parked/demo/A-1';

type TaskDef = { id: string; needs?: string[]; size?: 'S' | 'M'; projects?: string[] };

let dir: string;
let repo: string;
let worktree: string;
let clock: FakeClock;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' });

const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });

/** `transcriptsDir` keeps the config the same as the committed file's, which sets it too. */
const configFields = (overrides: Record<string, unknown>): Record<string, unknown> => ({
  verify: [CHECK],
  transcriptsDir: join(dir, 'transcripts'),
  ...overrides,
});

function makeConfig(overrides: Record<string, unknown> = {}): Config {
  return ConfigSchema.parse(configFields(overrides));
}

/** The config as specrun.config.json text. */
const configText = (overrides: Record<string, unknown> = {}): string =>
  `${JSON.stringify(configFields(overrides))}\n`;

/** The repo on main, and the spec branch checked out in its worktree. */
function setupRepo(tasks: TaskDef[], committedConfig?: Record<string, unknown>): void {
  const specDir = join(repo, 'specrun', 'specs', 'demo');
  mkdirSync(join(specDir, 'tasks'), { recursive: true });
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  if (committedConfig !== undefined) {
    writeFileSync(join(repo, 'specrun.config.json'), configText(committedConfig));
  }
  const spec = {
    title: 'Demo',
    tasks: tasks.map((t) => ({
      id: t.id,
      title: `Task ${t.id}`,
      phase: 1,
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
  git(repo, 'worktree', 'add', '-q', '-b', 'specrun/demo', worktree, 'main');
}

interface Harness {
  config?: Config;
  validateWorktreeConfig?: WorktreeConfigValidator;
  verifyLock?: VerifyLock;
  run?: ProcessRunner;
  signal?: AbortSignal;
  onPhase?: (phase: RunPhase) => void;
  onConfigChange?: (config: Config) => void;
}

interface Started {
  work: TaskWork;
  loaded: LoadedSpec;
  store: EventStore;
  logs: string[];
  task: (id: string) => SpecTask;
}

/** A task work as runSpec creates it after the worktree; every call starts a new "run". */
function start(h: Harness = {}): Started {
  const config = h.config ?? makeConfig();
  const loaded = loadSpec(worktree, config, 'demo');
  const eventsFile = join(loaded.dir, EVENTS_FILE);
  const store = createEventStore({ file: eventsFile, runId: 'run-1', clock });
  const logs: string[] = [];
  const work = createTaskWork({
    worktree,
    repoRoot: repo,
    spec: loaded,
    config,
    git: createGit(worktree, run),
    run: h.run ?? run,
    append: (event) => store.append(event),
    currentState: () => deriveState(loaded.spec, store.read().events),
    reporter: {
      ...nullReporter,
      log: (_level, message) => void logs.push(message),
      phase: (phase) => h.onPhase?.(phase),
    },
    signal: h.signal ?? new AbortController().signal,
    ...(h.verifyLock === undefined ? {} : { verifyLock: h.verifyLock }),
    validateWorktreeConfig:
      h.validateWorktreeConfig ?? (() => Promise.resolve({ kind: 'unavailable' })),
    ...(h.onConfigChange === undefined ? {} : { onConfigChange: h.onConfigChange }),
    logPaths: [relative(worktree, eventsFile), relative(worktree, join(loaded.dir, PROGRESS_FILE))],
    logDir: join(repo, '.specrun', 'logs', 'demo'),
    worktrees: true,
  });
  const task = (id: string): SpecTask => {
    const found = loaded.spec.tasks.find((t) => t.id === id);
    if (found === undefined) throw new Error(`no task ${id}`);
    return found;
  };
  return { work, loaded, store, logs, task };
}

/** The agent's work in the worktree and its complete_task call. */
function complete(
  edits: Record<string, string> = {},
  payload: Partial<CompleteTaskPayload> = {},
): TaskCompletion {
  for (const [file, text] of Object.entries(edits)) {
    mkdirSync(dirname(join(worktree, file)), { recursive: true });
    writeFileSync(join(worktree, file), text);
  }
  return {
    sessionId: 'session-1',
    payload: {
      summary: 'Adds the invoice export',
      commitMessage: 'feat: export invoices',
      notes: [],
      deviations: [],
      ...payload,
    },
  };
}

function events(): SpecrunEvent[] {
  return readEvents(join(worktree, 'specrun', 'specs', 'demo', EVENTS_FILE)).events;
}

function ofType<T extends EventType>(t: T): EventOf<T>[] {
  return events().filter((e): e is EventOf<T> => e.t === t);
}

const stepsOf = (task: string): string[][] =>
  ofType('verify.finished')
    .filter((e) => e.task === task)
    .map((e) => e.steps.map((step) => step.name));

const filesIn = (sha: string): string[] =>
  git(repo, 'show', '--name-only', '--format=', sha).trim().split('\n');

/** Uncommitted changes besides the run log, whose latest events go into the next commit. */
const workInTree = (): string[] =>
  git(worktree, 'status', '--porcelain')
    .split('\n')
    .filter((line) => line !== '' && !line.endsWith(EVENTS_FILE));

const refExists = (ref: string): boolean => {
  try {
    git(repo, 'rev-parse', '--verify', '--quiet', ref);
    return true;
  } catch {
    return false;
  }
};

/** A shell step that fails until it ran `green` times (each rerun counts). */
function countingStep(green: number): string {
  const counter = join(dir, 'count');
  return `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; echo "Error: run $n"; [ $n -ge ${green} ]`;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  worktree = join(repo, '.specrun', 'worktrees', 'demo');
  clock = createFakeClock(START);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('taskWork.settle', () => {
  it('logs the completion, verifies and commits the work with the run log', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start();
    work.begin('A-1');
    const settled = await work.settle(
      task('A-1'),
      complete({ 'invoices.ts': 'export {}\n' }),
      'session',
    );

    expect(settled).toEqual({ kind: 'committed', commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(events().map((e) => e.t)).toEqual([
      'task.completed',
      'verify.finished',
      'task.committed',
    ]);
    const commit = settled.kind === 'committed' ? settled.commit : '';
    expect(git(repo, 'log', '-1', '--format=%B', commit)).toContain('feat: export invoices (A-1)');
    expect(git(repo, 'log', '-1', '--format=%B', commit)).toContain('Specrun-Session: session-1');
    expect(filesIn(commit)).toEqual([
      'invoices.ts',
      'specrun/specs/demo/PROGRESS.md',
      'specrun/specs/demo/events.jsonl',
    ]);
    expect(git(repo, 'show', `${commit}:specrun/specs/demo/PROGRESS.md`)).toMatch(
      /\| A-1 +\|.*\| done /,
    );
    expect(ofType('task.committed')[0]).toMatchObject({ task: 'A-1', commit, filesChanged: 3 });
  });

  it('adds the verifyFinal steps only to the last open task', async () => {
    setupRepo([{ id: 'A-1' }, { id: 'A-2', needs: ['A-1'] }]);
    const { work, task } = start({
      config: makeConfig({ verifyFinal: [{ name: 'all', command: 'true' }] }),
    });
    await work.settle(task('A-1'), complete({ 'one.txt': '1' }), 'session');
    await work.settle(task('A-2'), complete({ 'two.txt': '2' }), 'session');

    expect(stepsOf('A-1')).toEqual([['check']]);
    expect(stepsOf('A-2')).toEqual([['check', 'all']]);
  });

  it("runs the task's project steps and the global ones, verifyFinal by the spec (MRD-7)", async () => {
    setupRepo([
      { id: 'A-1', projects: ['storefront'] },
      { id: 'A-2', needs: ['A-1'], projects: ['backoffice'] },
    ]);
    const { work, task } = start({
      config: makeConfig({
        projects: [
          { name: 'storefront', root: 'apps/storefront' },
          { name: 'backoffice', root: 'apps/backoffice' },
        ],
        verify: [
          { name: 'storefront-lint', command: 'true', projects: ['storefront'] },
          CHECK,
          { name: 'backoffice-lint', command: 'true', projects: ['backoffice'] },
        ],
        verifyFinal: [
          { name: 'storefront-e2e', command: 'true', projects: ['storefront'] },
          { name: 'backoffice-e2e', command: 'true', projects: ['backoffice'] },
        ],
      }),
    });
    await work.settle(task('A-1'), complete({ 'one.txt': '1' }), 'session');
    await work.settle(task('A-2'), complete({ 'two.txt': '2' }), 'session');

    expect(stepsOf('A-1')).toEqual([['storefront-lint', 'check']]);
    // The spec names no projects, so its final checks are every project's.
    expect(stepsOf('A-2')).toEqual([
      ['check', 'backoffice-lint', 'storefront-e2e', 'backoffice-e2e'],
    ]);
  });

  it('hands a red verify back as fix rounds, then blocks and parks the work after the last', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task, logs } = start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test ! -f fail.txt' }] }),
    });
    work.begin('A-1');
    const first = await work.settle(task('A-1'), complete({ 'fail.txt': 'x' }), 'session');
    const second = await work.settle(task('A-1'), complete(), 'session');
    const third = await work.settle(task('A-1'), complete(), 'session');

    expect(first).toEqual({ kind: 'fix', prompt: expect.stringContaining('fix round 1 of 2') });
    expect(second).toEqual({ kind: 'fix', prompt: expect.stringContaining('fix round 2 of 2') });
    expect(third).toEqual({ kind: 'blocked', step: 'check' });
    expect(ofType('verify.finished').map((e) => [e.round, e.ok])).toEqual([
      [0, false],
      [1, false],
      [2, false],
    ]);
    const [blocked] = ofType('task.blocked');
    expect(blocked).toMatchObject({ task: 'A-1', source: 'verify', parkedRef: REF });
    expect(blocked?.reason).toMatch(
      /^verify step "check" still failing after 2 fix round\(s\); log: /,
    );
    expect(git(repo, 'show', `${REF}:fail.txt`)).toBe('x');
    expect(existsSync(join(worktree, 'fail.txt'))).toBe(false);
    expect(workInTree()).toEqual([]);
    expect(git(repo, 'log', '-1', '--format=%s', 'specrun/demo').trim()).toBe(
      'chore(specrun): demo run log',
    );
    expect(logs.some((m) => m.startsWith('A-1 blocked (verify): verify step "check"'))).toBe(true);
  });

  it('puts the failure summary into the fix prompt and counts rounds from begin', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start({
      config: makeConfig({
        verifyFixRounds: 1,
        verify: [{ name: 'check', command: countingStep(5) }],
      }),
    });
    work.begin('A-1');
    const first = await work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session');
    work.begin('A-1');
    const again = await work.settle(task('A-1'), complete(), 'session');

    expect(first.kind === 'fix' && first.prompt).toContain('Error: run 2');
    expect(again).toEqual({ kind: 'fix', prompt: expect.stringContaining('fix round 1 of 1') });
  });

  it('commits without a fix round when a red verify step is green on its rerun (CTD-8)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start({
      config: makeConfig({ verify: [{ name: 'check', command: countingStep(2) }] }),
    });
    const settled = await work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session');

    expect(settled.kind).toBe('committed');
    expect(ofType('verify.finished').map((e) => [e.ok, e.steps[0]?.rerun])).toEqual([[true, true]]);
  });

  it('stages the work while verify runs and unstages it before a fix round (SRD-42)', async () => {
    writeFileSync(join(repo, 'gen.txt'), 'v1');
    setupRepo([{ id: 'A-1' }]);
    // Regenerating gen.txt must not count as a change; ok.txt only comes with the fix round.
    const command = 'printf v2 > gen.txt && git diff --exit-code -- gen.txt && test -f ok.txt';
    const { work, task } = start({
      config: makeConfig({ verifyFixRounds: 1, verify: [{ name: 'regen', command }] }),
    });
    const red = await work.settle(task('A-1'), complete({ 'gen.txt': 'v2' }), 'session');
    expect(red.kind).toBe('fix');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');

    const green = await work.settle(task('A-1'), complete({ 'ok.txt': 'ok' }), 'session');
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([false, true]);
    expect(filesIn(green.kind === 'committed' ? green.commit : '')).toEqual(
      expect.arrayContaining(['gen.txt', 'ok.txt']),
    );
    expect(workInTree()).toEqual([]);
  });

  it('writes the index before verify and commits it with the task (IXD-11)', async () => {
    const config = makeConfig();
    mkdirSync(join(repo, config.featuresDir), { recursive: true });
    writeFileSync(
      join(repo, config.featuresDir, 'README.md'),
      '# Features\n\n## Features\n\n| ID | Title | Summary |\n| --- | --- | --- |\n| billing/invoices | Invoices | Bills customers |\n',
    );
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start({
      config: makeConfig({ verify: [{ name: 'index', command: `test -f ${config.indexFile}` }] }),
    });
    const settled = await work.settle(task('A-1'), complete({ 'note.txt': 'x' }), 'session');

    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true]);
    expect(filesIn(settled.kind === 'committed' ? settled.commit : '')).toContain(config.indexFile);
  });

  it('creates no index file without a feature map or adrDir', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start();
    await work.settle(task('A-1'), complete({ 'note.txt': 'x' }), 'session');
    expect(existsSync(join(worktree, makeConfig().indexFile))).toBe(false);
  });

  it('records budget.exceeded when the task went over its size', async () => {
    setupRepo([{ id: 'A-1', size: 'S' }]);
    const { work, task, store } = start();
    const scope = { kind: 'task' as const, task: 'A-1' };
    store.append({
      t: 'session.started',
      scope,
      sessionId: null,
      segment: 0,
      attempt: 1,
      model: 'sonnet',
      reason: 'start',
      prompt: { protocol: 1, spec: 1, brief: 1, deps: 0 },
    });
    store.append({
      t: 'session.finished',
      scope,
      sessionId: 'session-1',
      segment: 0,
      outcome: 'completed',
      turns: 30,
      peakContext: 80_000,
      inputTokens: 1,
      outputTokens: 1,
      cacheRead: 1,
      cacheWrite: 1,
      costUsd: 0.2,
      durationMs: 1000,
    });
    await work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session');

    expect(ofType('budget.exceeded')).toMatchObject([
      { task: 'A-1', size: 'S', turns: 30, costUsd: 0.2, limit: { turns: 25, usd: 0.6 } },
    ]);
  });

  it('resets the index and logs no verify on an abort while waiting for the verify lock (CTD-10)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const lockFile = verifyLockFile(join(dir, 'home'));
    mkdirSync(dirname(lockFile), { recursive: true });
    writeFileSync(lockFile, '4242\n');
    const controller = new AbortController();
    const phases: RunPhase[] = [];
    const { work, task } = start({
      verifyLock: createVerifyLock({ file: lockFile, pid: 4243, isAlive: () => true, clock }),
      signal: controller.signal,
      onPhase: (phase) => {
        phases.push(phase);
        if (phase.kind === 'verify-wait') controller.abort();
      },
    });

    await expect(
      work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session'),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(phases).toEqual([{ kind: 'verify-wait', task: 'A-1', pid: 4242 }]);
    expect(ofType('task.completed')).toHaveLength(1);
    expect(ofType('verify.finished')).toEqual([]);
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(readFileSync(lockFile, 'utf8')).toBe('4242\n');
  });

  it('holds the verify lock while the steps run and releases it after (CTD-10)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const lockFile = verifyLockFile(join(dir, 'home'));
    const phases: RunPhase[] = [];
    const { work, task } = start({
      config: makeConfig({
        verify: [{ name: 'locked', command: `cat ${lockFile} > held.txt` }],
      }),
      verifyLock: createVerifyLock({ file: lockFile, pid: 4243, isAlive: () => true, clock }),
      onPhase: (phase) => phases.push(phase),
    });

    await work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session');

    expect(readFileSync(join(worktree, 'held.txt'), 'utf8')).toBe('4243\n');
    expect(phases.some((phase) => phase.kind === 'verify')).toBe(true);
    expect(existsSync(lockFile)).toBe(false);
  });

  it('releases the verify lock when a step cannot run (CTD-10)', async () => {
    setupRepo([{ id: 'A-1' }]);
    const lockFile = verifyLockFile(join(dir, 'home'));
    const failing: ProcessRunner = () => Promise.reject(new Error('spawn sh ENOENT'));
    const { work, task } = start({
      verifyLock: createVerifyLock({ file: lockFile, pid: 4243, isAlive: () => true, clock }),
      run: failing,
    });

    await expect(work.settle(task('A-1'), complete({ 'a.txt': 'a' }), 'session')).rejects.toThrow(
      'spawn sh ENOENT',
    );
    expect(existsSync(lockFile)).toBe(false);
  });
});

describe('taskWork.block', () => {
  it('parks no work when the tree has none beyond the run log', async () => {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start();
    await work.block(task('A-1'), { source: 'agent', reason: 'cannot do it', kind: 'other' });

    expect(ofType('task.blocked')).toEqual([
      expect.objectContaining({ source: 'agent', kind: 'other', reason: 'cannot do it' }),
    ]);
    expect(ofType('task.blocked')[0]).not.toHaveProperty('parkedRef');
    expect(refExists(REF)).toBe(false);
  });
});

describe('taskWork with a config change (SRD-41)', () => {
  function setupWithConfig(tasks: TaskDef[], overrides: Record<string, unknown> = {}): Config {
    setupRepo(tasks, overrides);
    return makeConfig(overrides);
  }

  it('verifies with the new steps, commits the config first and puts it in force', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const adopted: Config[] = [];
    const { work, task } = start({ config, onConfigChange: (next) => void adopted.push(next) });
    const changed = configText({ verify: [CHECK, { name: 'lint', command: 'echo lint' }] });
    const settled = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': changed, 'one.txt': '1' }),
      'session',
    );

    expect(stepsOf('A-1')).toEqual([['check', 'lint']]);
    expect(events().map((e) => e.t)).toEqual([
      'task.completed',
      'verify.finished',
      'config.committed',
      'task.committed',
    ]);
    const [committed] = ofType('config.committed');
    expect(committed).toMatchObject({
      addedSteps: ['lint'],
      propagation: { status: 'picked', branch: 'main' },
    });
    expect(filesIn(committed?.commit ?? '')).toEqual(['specrun.config.json']);
    expect(filesIn(settled.kind === 'committed' ? settled.commit : '')).not.toContain(
      'specrun.config.json',
    );
    expect(work.config().verify.map((step) => step.name)).toEqual(['check', 'lint']);
    expect(adopted.map((next) => next.verify.length)).toEqual([2]);
    expect(readFileSync(join(repo, 'specrun.config.json'), 'utf8')).toBe(changed);
    expect(ofType('task.completed')[0]?.payload.deviations).toEqual([]);
  });

  it('records a deviation when the change removes a verify step', async () => {
    const extra = { name: 'extra', command: 'true' };
    const config = setupWithConfig([{ id: 'A-1' }], { verify: [CHECK, extra] });
    const { work, task } = start({ config });
    await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText(), 'one.txt': '1' }),
      'session',
    );

    expect(stepsOf('A-1')).toEqual([['check']]);
    expect(ofType('task.completed')[0]?.payload.deviations).toEqual([
      expect.objectContaining({ kind: 'scope', what: expect.stringContaining('extra') }),
    ]);
    expect(ofType('config.committed')[0]?.removedSteps).toEqual(['extra']);
  });

  it('gives an invalid config back to the agent like a red verify round', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const { work, task } = start({ config });
    const red = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': '{ verify: ' }),
      'session',
    );
    const green = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ maxTurns: 99 }) }),
      'session',
    );

    expect(red.kind === 'fix' && red.prompt).toContain(
      'specrun.config.json in the worktree is not a valid',
    );
    expect(green.kind).toBe('committed');
    expect(stepsOf('A-1')[0]).toEqual(['config']);
    expect(ofType('verify.finished').map((e) => [e.round, e.ok])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(ofType('config.committed')[0]?.otherKeys).toEqual(['maxTurns']);
  });

  it('runs a changed setup before the verify steps', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const { work, task } = start({ config });
    await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ setup: 'echo setup' }) }),
      'session',
    );

    expect(stepsOf('A-1')).toEqual([['setup', 'check']]);
    expect(ofType('config.committed')[0]?.setupChanged).toBe(true);
  });

  it('leaves an uncommitted config in the main checkout alone and warns', async () => {
    const config = setupWithConfig([{ id: 'A-1' }]);
    const mine = configText({ maxTurns: 7 });
    writeFileSync(join(repo, 'specrun.config.json'), mine);
    const { work, task, logs } = start({ config });
    await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ maxTurns: 99 }) }),
      'session',
    );

    expect(ofType('config.committed')[0]?.propagation).toEqual({
      status: 'skipped',
      reason: 'specrun.config.json has uncommitted changes in the main checkout',
    });
    expect(readFileSync(join(repo, 'specrun.config.json'), 'utf8')).toBe(mine);
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
    expect(logs.some((m) => m.includes('cherry-pick'))).toBe(true);
  });

  it('parks the change of a blocked task and goes back to the committed config', async () => {
    const config = setupWithConfig([{ id: 'A-1' }, { id: 'A-2' }], { verifyFixRounds: 0 });
    const failing = configText({
      verifyFixRounds: 0,
      verify: [CHECK, { name: 'fails', command: 'false' }],
    });
    const { work, task } = start({ config });
    const blocked = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': failing }),
      'session',
    );
    await work.settle(task('A-2'), complete({ 'two.txt': '2' }), 'session');

    expect(blocked).toEqual({ kind: 'blocked', step: 'fails' });
    expect(work.config()).toEqual(config);
    expect(stepsOf('A-2')).toEqual([['check']]);
    expect(ofType('config.committed')).toEqual([]);
    expect(git(repo, 'show', `${REF}:specrun.config.json`)).toBe(failing);
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
  });
});

describe('taskWork with a config edit of a newer specrun build (SRD-44)', () => {
  const accepts: WorktreeConfigValidator = () => Promise.resolve({ kind: 'valid' });

  it('commits keys only the worktree build knows with the task, without a config commit', async () => {
    setupRepo([{ id: 'A-1' }], {});
    const { work, task, logs } = start({ validateWorktreeConfig: accepts });
    const settled = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) }),
      'session',
    );

    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([true]);
    expect(ofType('config.committed')).toEqual([]);
    expect(filesIn(settled.kind === 'committed' ? settled.commit : '')).toContain(
      'specrun.config.json',
    );
    expect(logs).toContain(
      'A-1 sets specrun.config.json keys this specrun build ignores: reviewDir',
    );
  });

  it('adopts the known keys but keeps the commit out of the main checkout', async () => {
    setupRepo([{ id: 'A-1' }], {});
    const { work, task } = start({ validateWorktreeConfig: accepts });
    await work.settle(
      task('A-1'),
      complete({
        'specrun.config.json': configText({ reviewDir: 'docs/reviews', maxTurns: 99 }),
      }),
      'session',
    );

    expect(ofType('config.committed')[0]).toMatchObject({
      otherKeys: ['maxTurns'],
      propagation: { status: 'skipped', reason: expect.stringContaining('(reviewDir)') },
    });
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('init');
  });

  it("gives the worktree build's problems to the agent", async () => {
    setupRepo([{ id: 'A-1' }], {});
    const rejectsOnce: WorktreeConfigValidator = vi
      .fn<WorktreeConfigValidator>()
      .mockResolvedValueOnce({ kind: 'invalid', problems: ['reviewDir: expected a string'] })
      .mockResolvedValue({ kind: 'valid' });
    const { work, task } = start({ validateWorktreeConfig: rejectsOnce });
    const red = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ reviewDir: 7 }) }),
      'session',
    );
    await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) }),
      'session',
    );

    expect(red.kind === 'fix' && red.prompt).toContain('reviewDir: expected a string');
    expect(ofType('verify.finished').map((e) => e.ok)).toEqual([false, true]);
  });

  it('rejects unknown keys when the worktree build has no say', async () => {
    setupRepo([{ id: 'A-1' }], {});
    const { work, task } = start();
    const red = await work.settle(
      task('A-1'),
      complete({ 'specrun.config.json': configText({ reviewDir: 'docs/reviews' }) }),
      'session',
    );

    expect(red.kind === 'fix' && red.prompt).toContain('Unrecognized key');
  });
});

describe('taskWork with parked work (RBD-3 … RBD-9)', () => {
  const OK_CHECK = { verify: [{ name: 'check', command: 'test -f ok.txt' }] };

  /** A-1 is blocked by verify with a.txt parked: `ok.txt` is missing in the worktree. */
  async function blockOnVerify(): Promise<TaskCompletion> {
    setupRepo([{ id: 'A-1' }]);
    const { work, task } = start({ config: makeConfig({ verifyFixRounds: 0, ...OK_CHECK }) });
    const completion = complete({ 'a.txt': 'a' }, { commitMessage: 'feat: export invoices' });
    expect(await work.settle(task('A-1'), completion, 'session')).toMatchObject({
      kind: 'blocked',
    });
    expect(ofType('task.blocked')).toMatchObject([{ source: 'verify', parkedRef: REF }]);
    return completion;
  }

  /** A-1 blocked by verify, A-2 committed: both added shared.txt, so restoring A-1 conflicts. */
  async function blockWithConflict(): Promise<void> {
    setupRepo([{ id: 'A-1' }, { id: 'A-2' }]);
    const { work, task } = start({
      config: makeConfig({
        verifyFixRounds: 0,
        verify: [{ name: 'check', command: 'test ! -f fail.txt' }],
      }),
    });
    await work.settle(
      task('A-1'),
      complete({ 'fail.txt': 'x', 'shared.txt': 'lorem\n' }),
      'session',
    );
    await work.settle(task('A-2'), complete({ 'shared.txt': 'ipsum\n' }), 'session');
    expect(ofType('task.committed').map((e) => e.task)).toEqual(['A-2']);
  }

  it('restores the parked work, re-verifies it green and deletes the parked ref (RBD-9)', async () => {
    const completion = await blockOnVerify();
    writeFileSync(join(worktree, 'ok.txt'), 'ok');
    git(worktree, 'add', 'ok.txt');
    git(worktree, 'commit', '-q', '-m', 'chore: add the fixture');
    const { work, task } = start({ config: makeConfig(OK_CHECK) });
    const restored = await work.restore(task('A-1'), REF, 'verify', 'abort');
    const settled = await work.settle(task('A-1'), completion, 're-verify');

    expect(restored).toEqual({ kind: 'restored', conflicts: [] });
    expect(ofType('task.restored')).toMatchObject([
      { task: 'A-1', parkedRef: REF, mode: 'verify', conflicts: [] },
    ]);
    expect(ofType('task.completed')).toHaveLength(1);
    const commit = settled.kind === 'committed' ? settled.commit : '';
    expect(filesIn(commit)).toContain('a.txt');
    expect(refExists(REF)).toBe(false);
    expect(workInTree()).toEqual([]);
  });

  it('keeps the earlier verify log when a re-verify continues the round, named by the tree', async () => {
    const completion = await blockOnVerify();
    const { work, task } = start({ config: makeConfig(OK_CHECK) });
    await work.restore(task('A-1'), REF, 'verify', 'abort');
    await work.settle(task('A-1'), completion, 're-verify');

    const [first, second] = ofType('verify.finished');
    expect([first?.round, second?.round]).toEqual([0, 1]);
    expect(first?.log).toMatch(new RegExp(`A-1-verify-0-${first?.tree?.slice(0, 7)}\\.log$`));
    expect(second?.log).toMatch(new RegExp(`A-1-verify-1-${second?.tree?.slice(0, 7)}\\.log$`));
    expect(first?.log.startsWith(join(repo, '.specrun', 'logs', 'demo'))).toBe(true);
    expect(existsSync(first?.log ?? '')).toBe(true);
    expect(existsSync(second?.log ?? '')).toBe(true);
  });

  it('blocks a re-verify that is still red at once and parks the work again (RBD-4)', async () => {
    const completion = await blockOnVerify();
    const { work, task } = start({ config: makeConfig(OK_CHECK) });
    await work.restore(task('A-1'), REF, 'verify', 'abort');
    const settled = await work.settle(task('A-1'), completion, 're-verify');

    expect(settled).toEqual({ kind: 'blocked', step: 'check' });
    const again = ofType('task.blocked')[1];
    expect(again).toMatchObject({ task: 'A-1', source: 'verify', parkedRef: REF });
    expect(again?.reason).toMatch(/^verify step "check" still failing on re-verify; log: .+/);
    expect(git(repo, 'show', `${REF}:a.txt`)).toBe('a');
    expect(existsSync(join(worktree, 'a.txt'))).toBe(false);
    expect(workInTree()).toEqual([]);
  });

  it('gives a verify of a parked completion a fresh fix-round budget', async () => {
    const completion = await blockOnVerify();
    const { work, task } = start({ config: makeConfig({ verifyFixRounds: 1, ...OK_CHECK }) });
    await work.restore(task('A-1'), REF, 'verify', 'keep');
    const settled = await work.settle(task('A-1'), completion, 'verify');

    expect(settled).toEqual({ kind: 'fix', prompt: expect.stringContaining('fix round 1 of 1') });
    expect(ofType('task.completed')).toHaveLength(1);
    expect(await work.settle(task('A-1'), complete({ 'ok.txt': 'ok' }), 'session')).toMatchObject({
      kind: 'committed',
    });
  });

  it('leaves conflicting parked work where it is and blocks again in a plain run (RBD-6)', async () => {
    await blockWithConflict();
    const { work, task, logs, loaded, store } = start({
      config: makeConfig({ verify: [{ name: 'check', command: 'test ! -f fail.txt' }] }),
    });
    const restored = await work.restore(task('A-1'), REF, 'verify', 'abort');
    expect(restored).toEqual({ kind: 'conflict', conflicts: ['shared.txt'] });
    const block = deriveState(loaded.spec, store.read().events).tasks.get('A-1')?.block;
    if (block === null || block === undefined) throw new Error('A-1 not blocked');
    work.blockOnConflict(task('A-1'), block, REF, restored.conflicts);

    expect(ofType('task.restored')).toEqual([]);
    expect(ofType('task.blocked').at(-1)).toMatchObject({
      task: 'A-1',
      source: 'verify',
      parkedRef: REF,
      reason: 'parked work conflicts with HEAD (shared.txt)',
    });
    expect(workInTree()).toEqual([]);
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toBe('ipsum\n');
    expect(git(repo, 'show', `${REF}:shared.txt`)).toBe('lorem\n');
    expect(logs.some((m) => m.includes('resolve by hand, --retry-blocked'))).toBe(true);
  });

  it('keeps the conflict markers and turns the restore into a session one (RBD-7)', async () => {
    await blockWithConflict();
    const { work, task } = start();
    const restored = await work.restore(task('A-1'), REF, 'verify', 'keep');

    expect(restored).toEqual({ kind: 'restored', conflicts: ['shared.txt'] });
    expect(ofType('task.restored')).toMatchObject([{ mode: 'session', conflicts: ['shared.txt'] }]);
    expect(readFileSync(join(worktree, 'shared.txt'), 'utf8')).toContain('<<<<<<<');
  });
});
