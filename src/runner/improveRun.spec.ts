import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import { createTestDriver, implicitAccount } from '../../test/fakes/fakeDriver.js';
import { createFakeSession, type FakeSegment } from '../../test/fakes/fakeSession.js';
import { reportedImprovement } from '../../test/fixtures/improve.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import type { EventOf, SpecrunEvent } from '../events/eventSchema.js';
import { readEvents } from '../events/eventStore.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import type { ReportedImprovement } from '../session/specrunTools.js';
import { improveRun, type ImproveRunResult } from './improveRun.js';
import { IMPROVE_ACTIVITY, nullReporter, type RunPhase, type RunReporter } from './reporter.js';
import { lockFile } from './lock.js';
import type { RunAccount } from './accountPool.js';
import { runSpec, type RunSpecDeps } from './runSpec.js';
import { createStopRequest, type StopControl } from './stopRequest.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const START = new Date('2026-11-09T10:00:00.000Z');
const HOUR = 3_600_000;
// Two full runs in the shared worktree come first.
const SHARED_TIMEOUT_MS = 30_000;
const PARTS = {
  protocol: '# Improve protocol',
  explore: '# Explore the codebase',
  design: '# Codebase design vocabulary',
};

let dir: string;
let repo: string;
let clock: FakeClock;
let config: Config;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' });

function writeSpec(name: string, title: string, taskIds: string[]): void {
  const specDir = join(repo, 'specrun', 'specs', name);
  mkdirSync(join(specDir, 'tasks'), { recursive: true });
  const spec = {
    title,
    tasks: taskIds.map((id) => ({
      id,
      title: `Add the ${id.toLowerCase()} module`,
      phase: 1,
      needs: [],
      model: 'default',
      size: 'M',
    })),
  };
  writeFileSync(join(specDir, 'tasks.yaml'), stringify(spec));
  writeFileSync(join(specDir, 'README.md'), `# ${title}\n`);
  for (const id of taskIds) writeFileSync(join(specDir, 'tasks', `${id}.md`), `# ${id} brief\n`);
}

function account(probe?: () => Promise<UsageSnapshot | null>): [RunAccount] {
  const { sessionMinLeft, weeklyMinLeft } = config.limits;
  return [implicitAccount(probe, { sessionMinLeft, weeklyMinLeft })];
}

const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });

const runDeps = (segments: FakeSegment[]): RunSpecDeps => ({
  repoRoot: repo,
  config,
  driver: createTestDriver({
    repoRoot: repo,
    clock,
    session: createFakeSession(segments, { gitEnv: env }),
    accounts: account(),
    run,
  }),
  run,
  clock,
  reporter: nullReporter,
  signal: new AbortController().signal,
  version: '0.0.0-test',
});

/** One spec `billing` run to done in its own worktree. */
async function finishedSpec(): Promise<string> {
  writeSpec('billing', 'Billing', ['BI-1']);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  const result = await runSpec(
    { spec: 'billing', base: 'main', retryBlocked: false, workspace: 'own' },
    runDeps([
      {
        edits: { 'src/invoice.ts': 'export const invoice = 1;\n' },
        payload: {
          deviations: [{ kind: 'ambiguity', what: 'Rounded totals to cents', why: 'Unclear' }],
        },
      },
    ]),
  );
  expect(result.reason).toBe('done');
  return join(repo, '.specrun', 'worktrees', 'billing');
}

/** Two specs `billing` and `catalog` run to done in the shared worktree. */
async function finishedShared(): Promise<string> {
  writeSpec('billing', 'Billing', ['BI-1']);
  writeSpec('catalog', 'Catalog', ['CA-1']);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  for (const [spec, file] of [
    ['billing', 'src/invoice.ts'],
    ['catalog', 'src/product.ts'],
  ] as const) {
    const result = await runSpec(
      { spec, base: 'main', retryBlocked: false, workspace: 'shared' },
      runDeps([{ edits: { [file]: 'export {};\n' } }]),
    );
    expect(result.reason).toBe('done');
  }
  return join(repo, '.specrun', 'worktrees', '.all');
}

interface ImproveHarness {
  specs?: [string, ...string[]];
  segments: FakeSegment[];
  probe?: () => Promise<UsageSnapshot | null>;
  stop?: StopControl;
  controller?: AbortController;
  reporter?: RunReporter;
  holder?: { pid: number; isAlive: (pid: number) => boolean };
}

async function improve(h: ImproveHarness) {
  const session = createFakeSession(h.segments, { gitEnv: env });
  const logs: string[] = [];
  const reported: SpecrunEvent[] = [];
  const reporter: RunReporter = h.reporter ?? {
    ...nullReporter,
    log: (_level, message) => void logs.push(message),
    event: (event) => void reported.push(event),
  };
  const signal = (h.controller ?? new AbortController()).signal;
  const result: ImproveRunResult = await improveRun(
    { specs: h.specs ?? ['billing'] },
    {
      ...runDeps([]),
      driver: createTestDriver({
        repoRoot: repo,
        clock,
        session: createFakeSession([]),
        improveSession: session,
        accounts: account(h.probe),
        reporter,
        signal,
        ...(h.stop === undefined ? {} : { stop: h.stop }),
        run,
      }),
      reporter,
      signal,
      ...(h.stop === undefined ? {} : { stop: h.stop }),
      ...(h.holder === undefined ? {} : { pid: h.holder.pid, isAlive: h.holder.isAlive }),
      promptParts: PARTS,
    },
  );
  return { result, session, logs, reported };
}

function eventsOf(worktree: string, spec: string): SpecrunEvent[] {
  return readEvents(join(worktree, 'specrun', 'specs', spec, 'events.jsonl')).events;
}

function finished(worktree: string, spec: string): EventOf<'improve.finished'>[] {
  return eventsOf(worktree, spec).filter(
    (e): e is EventOf<'improve.finished'> => e.t === 'improve.finished',
  );
}

const report = (improvements: ReportedImprovement[]): FakeSegment => ({
  toolCall: { tool: 'report_improvements', improvements },
});

const STATS = {
  turns: 5,
  peakContext: 25_000,
  inputTokens: 1000,
  outputTokens: 500,
  cacheRead: 20_000,
  cacheWrite: 4000,
  costUsd: 0.1,
  durationMs: 60_000,
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  clock = createFakeClock(START);
  config = ConfigSchema.parse({
    verify: [{ name: 'check', command: 'true' }],
    transcriptsDir: join(dir, 'transcripts'),
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('improveRun', () => {
  it(
    'stores the findings per spec, gives unknown specs to the owner and its session to the owner',
    async () => {
      const worktree = await finishedShared();
      const billing = reportedImprovement({ spec: 'billing', title: 'Merge the invoice modules' });
      const catalog = reportedImprovement({ spec: 'catalog', title: 'Deepen the product module' });
      const stray = reportedImprovement({ spec: 'inventory', title: 'Split the price rules' });
      const { result, session, reported } = await improve({
        specs: ['billing', 'catalog'],
        segments: [report([billing, catalog, stray])],
      });

      expect(result).toEqual({
        kind: 'reported',
        improvements: [billing, catalog, { ...stray, spec: 'catalog' }],
        costUsd: 0.1,
      });
      const { spec: _b, ...billingFinding } = billing;
      const { spec: _c, ...catalogFinding } = catalog;
      const { spec: _s, ...strayFinding } = stray;
      expect(finished(worktree, 'billing')).toMatchObject([
        {
          outcome: 'reported',
          sessionId: 'session-1',
          model: config.models.strong,
          account: 'default',
          improvements: [billingFinding],
          stats: null,
        },
      ]);
      expect(finished(worktree, 'catalog')).toMatchObject([
        { outcome: 'reported', improvements: [catalogFinding, strayFinding], stats: null },
      ]);
      const runId = finished(worktree, 'catalog')[0]?.runId;
      const ownerSession = eventsOf(worktree, 'catalog').filter(
        (e) => e.runId === runId && e.t.startsWith('session.'),
      );
      expect(ownerSession).toMatchObject([
        { t: 'session.started', scope: { kind: 'improve' }, account: 'default', segment: 0 },
        { t: 'session.identified', scope: { kind: 'improve' }, sessionId: 'session-1' },
        { t: 'session.finished', scope: { kind: 'improve' }, outcome: 'completed', ...STATS },
      ]);
      const billingRun = eventsOf(worktree, 'billing').filter(
        (e) => e.runId === finished(worktree, 'billing')[0]?.runId,
      );
      expect(billingRun.map((e) => e.t)).toEqual(['improve.finished']);
      expect(reported.filter((e) => e.t === 'improve.finished')).toMatchObject([
        { improvements: [catalogFinding, strayFinding] },
      ]);
      expect(finished(worktree, 'catalog')[0]).not.toHaveProperty('task');
      expect(session.inputs[0]?.cwd).toBe(worktree);
      expect(session.inputs[0]?.transcriptFile('session-1')).toBe(
        join(dir, 'transcripts', 'repo', 'catalog', 'improve', 'session-1-0.jsonl.gz'),
      );
    },
    SHARED_TIMEOUT_MS,
  );

  it(
    'commits the run log of every spec and leaves the worktree clean',
    async () => {
      const worktree = await finishedShared();
      await improve({ specs: ['billing', 'catalog'], segments: [report([])] });

      expect(git(worktree, 'status', '--porcelain')).toBe('');
      const subjects = git(worktree, 'log', '-2', '--format=%s').trim().split('\n');
      expect(subjects).toEqual([
        'chore(specrun): catalog run log',
        'chore(specrun): billing run log',
      ]);
      expect(git(worktree, 'show', 'HEAD:specrun/specs/catalog/events.jsonl')).toContain(
        '"improve.finished"',
      );
    },
    SHARED_TIMEOUT_MS,
  );

  it('gives the session the done tasks, their files and the deviations', async () => {
    await finishedSpec();
    const phases: RunPhase[] = [];
    const turns: string[] = [];
    const { session } = await improve({
      segments: [{ ...report([]), tools: [{ name: 'Read', input: { file_path: 'src/a.ts' } }] }],
      reporter: {
        ...nullReporter,
        phase: (phase) => void phases.push(phase),
        turn: (update) => void turns.push(update.task),
      },
    });

    const prompt = session.inputs[0]?.prompt ?? '';
    expect(prompt).toContain('# Improve protocol');
    expect(prompt).toContain('README: `specrun/specs/billing/README.md`');
    expect(prompt).toMatch(
      /- BI-1 Add the bi-1 module — commit [0-9a-f]{40} — `src\/invoice\.ts`\n/,
    );
    expect(prompt).toMatch(/- `[0-9a-f]{12}` BI-1 \[ambiguity\] Rounded totals to cents — Unclear/);
    expect(session.inputs[0]?.model).toBe(config.models.strong);
    expect(phases).toContainEqual({ kind: 'improve', specs: ['billing'], deviations: 1 });
    expect(turns).toEqual([IMPROVE_ACTIVITY]);
  });

  it('skips a dirty tree without starting the session', async () => {
    const worktree = await finishedSpec();
    writeFileSync(join(worktree, 'notes.txt'), 'draft\n');
    const { result, session, logs } = await improve({ segments: [report([])] });

    expect(result).toEqual({
      kind: 'skipped',
      reason: 'uncommitted changes in .specrun/worktrees/billing',
    });
    expect(logs).toContain('improve skipped — uncommitted changes in .specrun/worktrees/billing');
    expect(session.inputs).toHaveLength(0);
    expect(finished(worktree, 'billing')).toEqual([]);
  });

  it('parks an edit of the agent and leaves the tree clean', async () => {
    const worktree = await finishedSpec();
    const { result, logs } = await improve({
      segments: [{ ...report([]), edits: { 'src/invoice.ts': 'export const invoice = 2;\n' } }],
    });

    expect(result.kind).toBe('reported');
    expect(git(worktree, 'status', '--porcelain')).toBe('');
    expect(git(worktree, 'show', 'HEAD:src/invoice.ts')).toBe('export const invoice = 1;\n');
    const ref = 'refs/specrun/parked/billing/improve';
    expect(git(worktree, 'show', `${ref}:src/invoice.ts`)).toBe('export const invoice = 2;\n');
    expect(logs.some((m) => m.includes(`parked under ${ref}`))).toBe(true);
    // The log commit comes first, so the parked work holds only the agent's change.
    expect(git(worktree, 'show', '--name-only', '--format=', ref).trim()).toBe('src/invoice.ts');
  });

  it('skips when every account is weekly-low', async () => {
    const worktree = await finishedSpec();
    const low: UsageSnapshot = {
      session: { leftPercent: 90, resetsAt: new Date(START.getTime() + HOUR) },
      weekly: { leftPercent: 0, resetsAt: new Date(START.getTime() + 48 * HOUR) },
      source: 'probe',
      at: START,
      rejected: false,
    };
    const { result, session, logs } = await improve({
      segments: [report([])],
      probe: () => Promise.resolve(low),
    });

    expect(result).toEqual({ kind: 'skipped', reason: 'weekly limit' });
    expect(logs).toContain('improve skipped — weekly limit');
    expect(session.inputs).toHaveLength(0);
    expect(finished(worktree, 'billing')).toEqual([]);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it.each([
    [{ outcome: 'max-turns' as const }, `reached maxTurns (200)`],
    [{ outcome: 'error' as const, error: 'invalid request' }, 'invalid request'],
  ])('fails on %o with an improve.finished event', async (segment, why) => {
    config = ConfigSchema.parse({ ...config, maxTurns: 200 });
    const worktree = await finishedSpec();
    const { result, logs } = await improve({ segments: [{ ...segment, toolCall: null }] });

    expect(result).toEqual({ kind: 'failed', why });
    expect(logs.filter((line) => line.startsWith('improve failed:'))).toEqual([]);
    expect(finished(worktree, 'billing')).toMatchObject([
      { outcome: 'failed', error: why, improvements: [], stats: null },
    ]);
  });

  it('logs one failure line without an event when another run holds the lock', async () => {
    const worktree = await finishedSpec();
    const file = lockFile(repo, 'billing');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '424242\n');
    const { result, session, logs } = await improve({
      segments: [report([])],
      holder: { pid: 1, isAlive: (pid) => pid === 424242 },
    });

    expect(result.kind).toBe('failed');
    expect(logs.filter((line) => line.startsWith('improve failed:'))).toHaveLength(1);
    expect(session.inputs).toHaveLength(0);
    expect(finished(worktree, 'billing')).toEqual([]);
  });

  it('reports after the reminder', async () => {
    await finishedSpec();
    const found = reportedImprovement({ spec: 'billing' });
    const { result, session } = await improve({
      segments: [{ outcome: 'no-call', toolCall: null }, report([found])],
    });

    expect(session.inputs).toHaveLength(2);
    expect(result).toMatchObject({ kind: 'reported', improvements: [found] });
  });

  it('ends stopped without findings on a stop request', async () => {
    const worktree = await finishedSpec();
    const stop = createStopRequest();
    const { result, session } = await improve({
      stop,
      segments: [
        {
          outcome: 'interrupted',
          toolCall: null,
          inspect: () => stop.request(),
        },
      ],
    });

    expect(result).toEqual({ kind: 'stopped' });
    expect(session.inputs[0]?.signal.aborted).toBe(true);
    expect(finished(worktree, 'billing')).toMatchObject([
      { outcome: 'stopped', improvements: [], stats: null },
    ]);
    expect(git(worktree, 'status', '--porcelain')).toBe('');
  });

  it('ends interrupted on an abort', async () => {
    const worktree = await finishedSpec();
    const controller = new AbortController();
    const { result } = await improve({
      controller,
      segments: [{ outcome: 'interrupted', toolCall: null, inspect: () => controller.abort() }],
    });

    expect(result).toEqual({ kind: 'interrupted' });
    expect(finished(worktree, 'billing')).toMatchObject([
      { outcome: 'stopped', error: 'interrupted', stats: null },
    ]);
  });
});
