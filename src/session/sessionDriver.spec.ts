import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock, type FakeClock } from '../../test/fakes/fakeClock.js';
import {
  createFakeSession,
  DEFAULT_PAYLOAD,
  type FakeSegment,
  type FakeSession,
} from '../../test/fakes/fakeSession.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import type {
  CompleteTaskPayload,
  EventOf,
  EventType,
  SpecrunEvent,
} from '../events/eventSchema.js';
import { createEventStore, type EventStore } from '../events/eventStore.js';
import { FRESH_ENTRY, type SessionEntry } from '../events/taskState.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { createUsageStore, NO_USAGE_STORE, type UsageStore } from '../limits/usageStore.js';
import { runCommand } from '../process/run.js';
import type { RunAccount } from '../runner/accountPool.js';
import {
  IMPROVE_ACTIVITY,
  MERGE_ACTIVITY,
  nullReporter,
  type RunPhase,
  type RunReporter,
  type TurnUpdate,
} from '../runner/reporter.js';
import { createStopRequest, NO_STOP, type StopRequest } from '../runner/stopRequest.js';
import { PART_SEPARATOR, type PromptParts } from './buildPrompt.js';
import { limitResumePrompt } from './followUps.js';
import { improveLimitResumePrompt } from './improvePrompt.js';
import {
  createSessionDriver,
  toolDetail,
  type DriveInput,
  type DriveResult,
  type DriveScope,
  type Settle,
} from './sessionDriver.js';
import type { ReportedImprovement } from './specrunTools.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const START = new Date('2026-11-09T10:00:00.000Z');
const HOUR = 3_600_000;
const BRIEF = 'You implement the invoice export of the billing service.\n';
const BRIEF_PARTS: PromptParts = { protocol: 120, spec: 40, brief: 30, deps: 0 };
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };
const LIMITS = { sessionMinLeft: 15, weeklyMinLeft: 5 };
const OVERLOADED: FakeSegment = {
  outcome: 'error',
  toolCall: null,
  error: 'API Error: overloaded',
};
const FINDING: ReportedImprovement = {
  spec: 'billing-export',
  title: 'Merge the two invoice formatters',
  files: ['src/invoice/format.ts'],
  features: ['billing/export'],
  problem: 'Two formatters drift apart.',
  solution: 'One formatter module.',
  benefit: 'Exports and emails show the same totals.',
  sketch: { before: 'csv → formatA; pdf → formatB', after: 'csv, pdf → format' },
  strength: 'strong',
  size: 'S',
  deviations: [],
};

const TASK: DriveScope = {
  kind: 'task',
  spec: 'billing-export',
  task: 'BE-2',
  briefPath: 'docs/billing-export/tasks/BE-2.md',
};
const IMPROVE: DriveScope = {
  kind: 'improve',
  owner: 'billing-export',
  phase: { kind: 'improve', specs: ['billing-export'], deviations: 3 },
};
const MERGE: DriveScope = { kind: 'merge', conflicts: ['src/invoice/format.ts'] };
const SCOPES = [TASK, IMPROVE, MERGE];

let dir: string;
let repo: string;
let clock: FakeClock;
let store: EventStore;

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Billing service\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  clock = createFakeClock(START);
  store = createEventStore({ file: join(dir, 'events.jsonl'), runId: 'run-1', clock });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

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

/** `snapshots` are returned in order, then the last one again. */
function account(name: string, snapshots: UsageSnapshot[] = []): RunAccount {
  const queue = [...snapshots];
  return {
    name,
    limits: LIMITS,
    env: { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat-${name}` },
    probe: () => Promise.resolve(queue.length > 1 ? (queue.shift() ?? null) : (queue[0] ?? null)),
  };
}

function makeConfig(overrides: Record<string, unknown> = {}): Config {
  return ConfigSchema.parse({
    verify: [{ name: 'check', command: 'npm test' }],
    transcriptsDir: join(dir, 'transcripts'),
    ...overrides,
  });
}

interface Harness {
  segments: FakeSegment[];
  scope?: DriveScope;
  config?: Config;
  accounts?: [RunAccount, ...RunAccount[]];
  burn?: boolean;
  entry?: SessionEntry;
  compactAt?: number | null;
  reporter?: RunReporter;
  stop?: StopRequest;
  controller?: AbortController;
  usageStore?: UsageStore;
  base?: { turns: number; costUsd: number };
  /** Default: done with the reported call. */
  settle?: (call: unknown) => Settle<unknown>;
}

interface Drive {
  result: DriveResult<unknown>;
  session: FakeSession;
  prompts: number;
}

async function drive(h: Harness): Promise<Drive> {
  const session = createFakeSession(h.segments, { gitEnv: env });
  const config = h.config ?? makeConfig();
  const driver = createSessionDriver({
    repoRoot: repo,
    accounts: h.accounts ?? [account('default', [snapshot(90)])],
    burn: h.burn ?? false,
    clock,
    usageStore: h.usageStore ?? NO_USAGE_STORE,
    reporter: h.reporter ?? nullReporter,
    stop: h.stop ?? NO_STOP,
    signal: (h.controller ?? new AbortController()).signal,
    sessions: { task: session, improve: session },
    run: (cmd, args, opts) => runCommand(cmd, args, { ...opts, env }),
  });
  let prompts = 0;
  const settle = h.settle ?? ((call: unknown): Settle<unknown> => ({ kind: 'done', value: call }));
  const input: DriveInput<unknown> = {
    scope: h.scope ?? TASK,
    cwd: repo,
    model: 'opus',
    config: () => config,
    prompt: () => {
      prompts += 1;
      return { text: BRIEF, parts: BRIEF_PARTS };
    },
    compactAt: h.compactAt ?? null,
    entry: h.entry ?? FRESH_ENTRY,
    ...(h.base === undefined ? {} : { base: h.base }),
    log: (event) => store.append(event),
    verifyCommands: ['npm test'],
    settle: (call) => Promise.resolve(settle(call)),
  };
  const result = await driver.drive(input);
  return { result, session, prompts };
}

function events(): SpecrunEvent[] {
  return store.read().events;
}

function ofType<T extends EventType>(t: T): EventOf<T>[] {
  return events().filter((e): e is EventOf<T> => e.t === t);
}

function started(): [string, string | null, number][] {
  return ofType('session.started').map((e) => [e.reason, e.sessionId, e.segment]);
}

function logs(into: string[]): RunReporter {
  return { ...nullReporter, log: (_level, message) => void into.push(message) };
}

describe('toolDetail', () => {
  it('shows the first line of a file, path, command or pattern', () => {
    expect(toolDetail({ file_path: 'src/invoice.ts' })).toBe('src/invoice.ts');
    expect(toolDetail({ command: 'npm test\nnpm run lint' })).toBe('npm test');
    expect(toolDetail(42)).toBe('');
  });
});

describe('session driver: limits', () => {
  it('waits for the reset after a limit hit and resumes the same session', async () => {
    const resetsAt = new Date(START.getTime() + HOUR);
    const { result, session } = await drive({
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(result).toMatchObject({ kind: 'settled', value: DEFAULT_PAYLOAD });
    expect(ofType('limit.wait')).toMatchObject([
      {
        task: 'BE-2',
        reason: 'limit-hit',
        until: new Date(resetsAt.getTime() + 60_000).toISOString(),
      },
    ]);
    expect(clock.now().getTime()).toBeGreaterThanOrEqual(resetsAt.getTime() + 60_000);
    expect(started()).toEqual([
      ['start', null, 0],
      ['limit-resume', 'session-1', 1],
    ]);
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
    expect(session.inputs[1]?.prompt).toBe(limitResumePrompt());
  });

  it('ends weekly before a segment when the weekly window is low', async () => {
    const { result, session } = await drive({
      accounts: [account('default', [snapshot(90, 2)])],
      segments: [{}],
    });

    expect(result).toMatchObject({ kind: 'weekly', totals: { segments: 0 } });
    expect(session.inputs).toHaveLength(0);
  });

  it('ends weekly after a limit hit when the weekly window turned low', async () => {
    const { result, session } = await drive({
      segments: [{ outcome: 'limit', toolCall: null, usage: snapshot(90, 2) }, {}],
    });

    expect(result).toMatchObject({ kind: 'weekly', totals: { segments: 1 } });
    expect(session.inputs).toHaveLength(1);
  });

  it('waits before a segment while the session window is low', async () => {
    const { result } = await drive({
      accounts: [account('default', [snapshot(10), snapshot(90)])],
      segments: [{}],
    });

    expect(result.kind).toBe('settled');
    expect(ofType('limit.wait')).toMatchObject([{ reason: 'session-low', task: 'BE-2' }]);
    expect(ofType('usage.snapshot').map((e) => e.sessionLeft)).toEqual([10, 90]);
  });

  it('logs waits outside a task without a task', async () => {
    await drive({
      scope: IMPROVE,
      accounts: [account('default', [snapshot(10), snapshot(90)])],
      segments: [{ toolCall: { tool: 'report_improvements', improvements: [] } }],
    });

    expect(ofType('limit.wait')).toHaveLength(1);
    expect(ofType('limit.wait')[0]).not.toHaveProperty('task');
  });
});

describe('session driver: transient errors', () => {
  it('waits and resumes the same session after an overloaded error', async () => {
    const messages: string[] = [];
    const { result, session } = await drive({
      segments: [OVERLOADED, {}],
      reporter: logs(messages),
    });

    expect(result.kind).toBe('settled');
    expect(ofType('limit.wait')).toMatchObject([
      {
        task: 'BE-2',
        reason: 'error-retry',
        until: new Date(START.getTime() + 60_000).toISOString(),
      },
    ]);
    expect(started()).toEqual([
      ['start', null, 0],
      ['error-retry', 'session-1', 1],
    ]);
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
    expect(messages).toContain('BE-2 session error (API Error: overloaded), retry 1/2 in 60 s');
  });

  it('refills the retry budget after a healthy segment (RBD-24)', async () => {
    let settles = 0;
    const { result } = await drive({
      config: makeConfig({ transientRetries: 1 }),
      segments: [OVERLOADED, {}, OVERLOADED, {}],
      settle: (call) => {
        settles += 1;
        return settles === 1
          ? { kind: 'continue', reason: 'verify-fix', prompt: 'Verification failed.' }
          : { kind: 'done', value: call };
      },
    });

    expect(result.kind).toBe('settled');
    expect(ofType('limit.wait')).toHaveLength(2);
    expect(ofType('session.started').map((e) => e.reason)).toEqual([
      'start',
      'error-retry',
      'verify-fix',
      'error-retry',
    ]);
  });

  it('fails with source error once transientRetries are used up', async () => {
    const { result } = await drive({
      config: makeConfig({ transientRetries: 1 }),
      segments: [OVERLOADED, OVERLOADED],
    });

    expect(ofType('limit.wait')).toHaveLength(1);
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'API Error: overloaded' },
    });
  });

  it('fails a non-transient error at once', async () => {
    const { result } = await drive({
      segments: [{ outcome: 'error', toolCall: null, error: 'TypeError: invoice is undefined' }],
    });

    expect(ofType('limit.wait')).toHaveLength(0);
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'TypeError: invoice is undefined' },
    });
  });
});

describe('session driver: outcomes', () => {
  it.each([
    [TASK, 'ended without calling complete_task or block_task, also after a reminder'],
    [IMPROVE, 'ended without calling report_improvements, also after a reminder'],
    [MERGE, 'ended without calling complete_task, also after a reminder'],
  ])('reminds a $kind session once, then fails', async (scope, reason) => {
    const noCall: FakeSegment = { outcome: 'no-call', toolCall: null };
    const { result, session } = await drive({ scope, segments: [noCall, noCall] });

    expect(ofType('session.started').map((e) => e.reason)).toEqual(['start', 'nudge']);
    expect(session.inputs[1]?.prompt).toContain('nothing was recorded');
    expect(session.inputs[1]?.resumeSessionId).toBe('session-1');
    expect(result).toMatchObject({ kind: 'failed', cause: { source: 'protocol', reason } });
  });

  it('fails a task with the agent kind on block_task', async () => {
    const { result } = await drive({ segments: [{ outcome: 'blocked' }] });
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'agent', reason: 'cannot do it', kind: 'other' },
    });
  });

  it('fails a task blocked without a block_task call with source error', async () => {
    const { result } = await drive({ segments: [{ outcome: 'blocked', toolCall: null }] });
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'blocked without a block_task call' },
    });
  });

  it('fails a blocked improve session and a blocked merge session with their reasons', async () => {
    const improve = await drive({ scope: IMPROVE, segments: [{ outcome: 'blocked' }] });
    expect(improve.result).toMatchObject({
      kind: 'failed',
      cause: { reason: 'the session ended blocked' },
    });
    const merge = await drive({ scope: MERGE, segments: [{ outcome: 'blocked' }] });
    expect(merge.result).toMatchObject({ kind: 'failed', cause: { reason: 'cannot do it' } });
  });

  it('fails on max turns', async () => {
    const { result } = await drive({
      config: makeConfig({ maxTurns: 40 }),
      segments: [{ outcome: 'max-turns', toolCall: null }],
    });
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'max-turns', reason: 'reached maxTurns (40)' },
    });
  });

  it('fails a completed session without the closing tool call', async () => {
    const task = await drive({ segments: [{ toolCall: null }] });
    expect(task.result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'completed without a complete_task call' },
    });
    const improve = await drive({ scope: IMPROVE, segments: [{}] });
    expect(improve.result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'completed without a report_improvements call' },
    });
  });

  it('settles an improve session with the reported improvements', async () => {
    const seen: unknown[] = [];
    const { result } = await drive({
      scope: IMPROVE,
      segments: [{ toolCall: { tool: 'report_improvements', improvements: [FINDING] } }],
      settle: (call) => {
        seen.push(call);
        return { kind: 'done', value: 'reported' };
      },
    });

    expect(seen).toEqual([[FINDING]]);
    expect(result).toMatchObject({ kind: 'settled', value: 'reported' });
  });

  it('resumes the same session on continue and fails on fail', async () => {
    const payloads: CompleteTaskPayload[] = [];
    let settles = 0;
    const { result, session } = await drive({
      segments: [{}, { payload: { summary: 'Fixed the export.' } }],
      settle: (call) => {
        payloads.push(call as CompleteTaskPayload);
        settles += 1;
        return settles === 1
          ? { kind: 'continue', reason: 'verify-fix', prompt: 'Verification failed.' }
          : { kind: 'fail', why: 'conflict markers left in src/invoice/format.ts' };
      },
    });

    expect(started()).toEqual([
      ['start', null, 0],
      ['verify-fix', 'session-1', 1],
    ]);
    expect(session.inputs[1]).toMatchObject({
      resumeSessionId: 'session-1',
      prompt: 'Verification failed.',
    });
    expect(payloads.map((p) => p.summary)).toEqual(['Implemented the task.', 'Fixed the export.']);
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { source: 'error', reason: 'conflict markers left in src/invoice/format.ts' },
    });
  });

  it('sums the segments into totals', async () => {
    const { result } = await drive({
      segments: [
        { outcome: 'limit', toolCall: null, stats: { turns: 3, costUsd: 0.25, peakContext: 40 } },
        { stats: { turns: 4, costUsd: 0.5, peakContext: 30 } },
      ],
    });

    expect(result.totals).toEqual({
      sessionId: 'session-1',
      segments: 2,
      account: 'default',
      turns: 7,
      peakContext: 40,
      inputTokens: 2000,
      outputTokens: 1000,
      cacheRead: 40_000,
      cacheWrite: 8000,
      costUsd: 0.75,
      durationMs: 120_000,
    });
  });

  it('adds the base and the earlier segments to turn updates', async () => {
    const turns: TurnUpdate[] = [];
    await drive({
      base: { turns: 12, costUsd: 1 },
      segments: [
        { outcome: 'limit', toolCall: null, stats: { turns: 3, costUsd: 0.25 } },
        { tools: [{ name: 'Read', input: { file_path: 'src/invoice.ts' } }] },
      ],
      reporter: { ...nullReporter, turn: (update) => void turns.push(update) },
    });

    expect(turns).toEqual([{ task: 'BE-2', turns: 16, context: 10, costUsd: 1.25 }]);
  });
});

describe('session driver: events and reporter', () => {
  it('logs the session events with the scope, account and prompt parts', async () => {
    await drive({ entry: { ...FRESH_ENTRY, attempt: 3 }, segments: [{}] });

    expect(events().map((e) => e.t)).toEqual([
      'usage.snapshot',
      'session.started',
      'session.identified',
      'session.finished',
      'analytics.session',
    ]);
    const scope = { kind: 'task', task: 'BE-2' };
    expect(ofType('session.started')).toMatchObject([
      { scope, account: 'default', attempt: 3, model: 'opus', prompt: BRIEF_PARTS },
    ]);
    expect(ofType('session.identified')).toMatchObject([
      { scope, sessionId: 'session-1', segment: 0 },
    ]);
    expect(ofType('session.finished')).toMatchObject([
      { scope, account: 'default', sessionId: 'session-1', outcome: 'completed' },
    ]);
    expect(ofType('analytics.session')).toMatchObject([{ scope, sessionId: 'session-1' }]);
  });

  it.each([
    {
      scope: IMPROVE,
      phase: { kind: 'improve', specs: ['billing-export'], deviations: 3 },
      activity: IMPROVE_ACTIVITY,
      folder: 'billing-export/improve',
    },
    {
      scope: MERGE,
      phase: { kind: 'merge', conflicts: ['src/invoice/format.ts'] },
      activity: MERGE_ACTIVITY,
      folder: 'all/merge',
    },
  ])('logs the $scope.kind session with attempt 1, no parts and its own transcript', async (c) => {
    const { scope, phase, activity, folder } = c;
    const sessionScope = { kind: scope.kind };
    const phases: RunPhase[] = [];
    const tools: string[] = [];
    const { session } = await drive({
      scope,
      entry: { ...FRESH_ENTRY, attempt: 4 },
      segments: [
        {
          toolCall: { tool: 'report_improvements', improvements: [] },
          tools: [{ name: 'Grep', input: { pattern: 'formatInvoice' } }],
        },
      ],
      reporter: {
        ...nullReporter,
        phase: (phase) => void phases.push(phase),
        activity: (update) => void tools.push(`${update.task} ${update.detail}`),
      },
    });

    expect(ofType('session.started')).toMatchObject([
      { scope: sessionScope, attempt: 1, prompt: NO_PARTS },
    ]);
    expect(ofType('analytics.session')).toMatchObject([{ scope: sessionScope }]);
    expect(session.inputs[0]?.transcriptFile('session-1')).toBe(
      join(dir, 'transcripts', basename(repo), folder, 'session-1-0.jsonl.gz'),
    );
    expect(tools).toEqual([`${activity} formatInvoice`]);
    expect(phases).toContainEqual(phase);
  });

  it('writes task transcripts per spec and task with the segment', async () => {
    const { session } = await drive({ segments: [{}] });
    expect(session.inputs[0]?.transcriptFile('session-1')).toBe(
      join(dir, 'transcripts', basename(repo), 'billing-export', 'BE-2', 'session-1-0.jsonl.gz'),
    );
  });

  it('only warns when analytics fail', async () => {
    const messages: string[] = [];
    const { result } = await drive({
      segments: [{ transcript: 'broken' }],
      reporter: logs(messages),
    });

    expect(result.kind).toBe('settled');
    expect(ofType('analytics.session')).toHaveLength(0);
    expect(messages.some((m) => m.startsWith('analytics for BE-2 failed: '))).toBe(true);
  });
});

describe('session driver: HEAD policy', () => {
  const agentCommit: FakeSegment = {
    edits: { 'src/invoice.ts': 'export const total = 0;\n' },
    commit: 'feat: invoice total',
  };

  it('undoes an agent commit of a task with a soft reset and records the violation', async () => {
    const before = git('rev-parse', 'HEAD');
    await drive({ segments: [agentCommit] });

    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(existsSync(join(repo, 'src', 'invoice.ts'))).toBe(true);
    expect(ofType('protocol.violation')).toMatchObject([
      { task: 'BE-2', kind: 'agent-commit', detail: expect.stringContaining('soft-reset') },
    ]);
  });

  it('undoes an agent commit of the improve session and warns', async () => {
    const before = git('rev-parse', 'HEAD');
    const messages: string[] = [];
    await drive({
      scope: IMPROVE,
      segments: [{ ...agentCommit, toolCall: { tool: 'report_improvements', improvements: [] } }],
      reporter: logs(messages),
    });

    const after = messages.find((m) => m.startsWith('improve session moved HEAD'));
    expect(git('rev-parse', 'HEAD')).toBe(before);
    expect(after).toMatch(/^improve session moved HEAD [0-9a-f]{7} → [0-9a-f]{7}; soft-reset$/);
    expect(ofType('protocol.violation')).toHaveLength(0);
  });

  it('never resets HEAD for the merge session', async () => {
    const before = git('rev-parse', 'HEAD');
    await drive({ scope: MERGE, segments: [agentCommit] });

    expect(git('rev-parse', 'HEAD')).not.toBe(before);
    expect(ofType('protocol.violation')).toHaveLength(0);
  });
});

describe('session driver: prompts', () => {
  it('builds the compaction prompt lazily for a resumed segment', async () => {
    const entry: SessionEntry = {
      sessionId: 'session-7',
      segment: 2,
      previous: null,
      attempt: 1,
      next: { reason: 'crash-resume', prompt: 'The runner was interrupted.' },
    };
    const compacting = await drive({ entry, compactAt: 150_000, segments: [{}] });
    expect(compacting.prompts).toBe(1);
    expect(compacting.session.inputs[0]).toMatchObject({
      resumeSessionId: 'session-7',
      prompt: 'The runner was interrupted.',
      compaction: { window: 150_000, taskPrompt: BRIEF },
    });
    expect(started()).toEqual([['crash-resume', 'session-7', 2]]);

    const plain = await drive({ entry, segments: [{}] });
    expect(plain.prompts).toBe(0);
    expect(plain.session.inputs[0]?.compaction).toBeNull();
  });

  it('keeps a block-retry follow-up after the prompt on a fresh task start (RBD-5)', async () => {
    const { session } = await drive({
      entry: { ...FRESH_ENTRY, attempt: 2, next: { reason: 'block-retry', prompt: 'Retry it.' } },
      segments: [{}],
    });

    expect(session.inputs[0]?.prompt).toBe(`${BRIEF.trimEnd()}${PART_SEPARATOR}Retry it.\n`);
    expect(ofType('session.started')).toMatchObject([
      { reason: 'block-retry', segment: 0, prompt: BRIEF_PARTS },
    ]);
  });

  it('drops any other follow-up on a fresh task start and logs it as start', async () => {
    const { session } = await drive({
      entry: { ...FRESH_ENTRY, next: { reason: 'crash-resume', prompt: 'Resume.' } },
      segments: [{ outcome: 'limit', toolCall: null, sessionId: null }, {}],
    });

    expect(session.inputs.map((input) => input.prompt)).toEqual([BRIEF, BRIEF]);
    expect(session.inputs[1]?.previous).toBeNull();
    expect(started()).toEqual([
      ['start', null, 0],
      ['start', null, 0],
    ]);
  });

  it('appends the follow-up to the improve prompt when there is no session to resume', async () => {
    const { session } = await drive({
      scope: IMPROVE,
      segments: [
        { outcome: 'limit', toolCall: null, sessionId: null },
        { toolCall: { tool: 'report_improvements', improvements: [] } },
      ],
    });

    expect(session.inputs[1]).toMatchObject({
      resumeSessionId: null,
      prompt: `${BRIEF}\n${improveLimitResumePrompt()}\n`,
    });
    expect(started()).toEqual([
      ['start', null, 0],
      ['limit-resume', null, 0],
    ]);
  });
});

describe('session driver: stop and abort', () => {
  it.each(SCOPES)('ends a $kind drive stopped on a stop request during a wait', async (scope) => {
    const stop = createStopRequest();
    const { result, session } = await drive({
      scope,
      accounts: [account('default', [snapshot(10)])],
      segments: [{}],
      stop,
      reporter: { ...nullReporter, waiting: () => stop.request() },
    });

    expect(result.kind).toBe('stopped');
    expect(session.inputs).toHaveLength(0);
    expect(clock.now().getTime()).toBeLessThan(START.getTime() + HOUR);
  });

  it('aborts a running improve segment on a stop request', async () => {
    const stop = createStopRequest();
    const { result, session } = await drive({
      scope: IMPROVE,
      stop,
      segments: [{ outcome: 'interrupted', toolCall: null, inspect: () => stop.request() }],
    });

    expect(session.inputs[0]?.signal.aborted).toBe(true);
    expect(result.kind).toBe('stopped');
  });

  it('checks for a stop before each improve segment', async () => {
    const stop = createStopRequest();
    const { result, session } = await drive({
      scope: MERGE,
      stop,
      segments: [{ outcome: 'limit', toolCall: null, inspect: () => stop.request() }, {}],
    });

    expect(session.inputs).toHaveLength(1);
    expect(result).toMatchObject({ kind: 'stopped', totals: { segments: 1 } });
  });

  it('fails an improve segment interrupted without a stop or abort', async () => {
    const { result } = await drive({
      scope: IMPROVE,
      segments: [{ outcome: 'interrupted', toolCall: null }],
    });
    expect(result).toMatchObject({
      kind: 'failed',
      cause: { reason: 'the session was interrupted' },
    });
  });

  it('lets a running task segment finish on a stop request', async () => {
    const stop = createStopRequest();
    const { result, session } = await drive({
      stop,
      segments: [{ inspect: () => stop.request() }],
    });

    expect(session.inputs[0]?.signal.aborted).toBe(false);
    expect(result.kind).toBe('settled');
  });

  it('ends interrupted without rejecting on an abort during a wait', async () => {
    const controller = new AbortController();
    const { result, session } = await drive({
      controller,
      accounts: [
        {
          ...account('default'),
          probe: () => {
            controller.abort();
            return Promise.resolve(snapshot(5));
          },
        },
      ],
      segments: [{}],
    });

    expect(result.kind).toBe('interrupted');
    expect(session.inputs).toHaveLength(0);
  });

  it('ends interrupted on an aborted task segment', async () => {
    const controller = new AbortController();
    const { result } = await drive({
      controller,
      segments: [{ outcome: 'interrupted', toolCall: null, inspect: () => controller.abort() }],
    });
    expect(result.kind).toBe('interrupted');
  });

  it('removes its stop listeners when it returns', async () => {
    const control = createStopRequest();
    let listening = 0;
    const stop: StopRequest = {
      get requested() {
        return control.requested;
      },
      onRequest: (listener) => {
        listening += 1;
        const unsubscribe = control.onRequest(listener);
        return () => {
          listening -= 1;
          unsubscribe();
        };
      },
    };
    await drive({
      scope: IMPROVE,
      stop,
      accounts: [account('default', [snapshot(10), snapshot(90)])],
      segments: [{ toolCall: { tool: 'report_improvements', improvements: [] } }],
    });
    expect(listening).toBe(0);
  });
});

describe('session driver: accounts', () => {
  const accountsOf = (t: EventType): (string | undefined)[] =>
    events()
      .filter((e) => e.t === t)
      .map((e) => ('account' in e ? e.account : undefined));

  const usageStore = (): UsageStore =>
    createUsageStore({ homedir: () => dir, now: () => clock.now(), onWarning: () => undefined });

  it('runs on the fallback when the priority account is weekly-low', async () => {
    const { result, session } = await drive({
      accounts: [account('p', [snapshot(90, 2)]), account('f', [snapshot(90)])],
      segments: [{}],
    });

    expect(result.kind).toBe('settled');
    expect(result.totals.account).toBe('f');
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-f' });
    expect(ofType('account.switched')).toMatchObject([
      { task: 'BE-2', from: 'p', to: 'f', reason: 'weekly-low' },
    ]);
    expect(accountsOf('session.started')).toEqual(['f']);
    expect(accountsOf('session.finished')).toEqual(['f']);
    expect(accountsOf('usage.snapshot')).toEqual(['p', 'f']);
  });

  it('writes the implicit account default on every account-carrying event', async () => {
    const resetsAt = new Date(START.getTime() + HOUR);
    await drive({
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    const carrying: EventType[] = [
      'session.started',
      'session.finished',
      'usage.snapshot',
      'limit.wait',
    ];
    expect(carrying.map((t) => [t, new Set(accountsOf(t))])).toEqual(
      carrying.map((t) => [t, new Set(['default'])]),
    );
    expect(ofType('account.switched')).toEqual([]);
  });

  it('logs no account switch outside a task', async () => {
    const { session } = await drive({
      scope: IMPROVE,
      accounts: [account('p', [snapshot(90, 2)]), account('f', [snapshot(90)])],
      segments: [{ toolCall: { tool: 'report_improvements', improvements: [] } }],
    });

    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-f' });
    expect(ofType('account.switched')).toEqual([]);
  });

  it('skips a priority account the usage store knows is out for the week, without probing it', async () => {
    const stored = usageStore();
    stored.recordSnapshot('p', {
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
    const { session } = await drive({
      accounts: [priority, account('f', [snapshot(90)])],
      usageStore: stored,
      segments: [{}],
    });

    expect(probed).toBe(0);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-f' });
    expect(accountsOf('usage.snapshot')).toEqual(['p', 'f']);
  });

  it('waits for the priority account without burn when its session window is low', async () => {
    const { session } = await drive({
      accounts: [account('p', [snapshot(10), snapshot(90)]), account('f', [snapshot(90)])],
      segments: [{}],
    });

    expect(ofType('limit.wait')).toMatchObject([
      { task: 'BE-2', account: 'p', reason: 'session-low' },
    ]);
    expect(ofType('account.switched')).toEqual([]);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-p' });
  });

  it('runs on the fallback with burn when the priority session window is low', async () => {
    const { session } = await drive({
      accounts: [account('p', [snapshot(10)]), account('f', [snapshot(90)])],
      burn: true,
      segments: [{}],
    });

    expect(ofType('limit.wait')).toEqual([]);
    expect(ofType('account.switched')).toMatchObject([
      { from: 'p', to: 'f', reason: 'session-low' },
    ]);
    expect(session.inputs[0]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-f' });
  });

  it('resumes the same session on the fallback after a limit hit with burn', async () => {
    const stored = usageStore();
    const resetsAt = new Date(START.getTime() + HOUR);
    const { session } = await drive({
      accounts: [account('p', [snapshot(90)]), account('f', [snapshot(90)])],
      burn: true,
      usageStore: stored,
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(ofType('limit.wait')).toEqual([]);
    expect(clock.now().getTime()).toBeLessThan(resetsAt.getTime());
    expect(ofType('session.started').map((e) => [e.reason, e.sessionId, e.account])).toEqual([
      ['start', null, 'p'],
      ['limit-resume', 'session-1', 'f'],
    ]);
    expect(ofType('account.switched')).toMatchObject([{ from: 'p', to: 'f', reason: 'limit-hit' }]);
    expect(session.inputs[1]?.env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-f' });
    expect(stored.read().get('p')?.blockedUntil).toEqual(new Date(resetsAt.getTime() + 60_000));
  });

  it('waits for the reset and resumes on the same account after a limit hit without burn', async () => {
    const resetsAt = new Date(START.getTime() + HOUR);
    await drive({
      accounts: [account('p', [snapshot(90)]), account('f', [snapshot(90)])],
      segments: [{ outcome: 'limit', toolCall: null, limitResetsAt: resetsAt }, {}],
    });

    expect(ofType('limit.wait')).toMatchObject([{ account: 'p', reason: 'limit-hit' }]);
    expect(ofType('session.started').map((e) => e.account)).toEqual(['p', 'p']);
    expect(ofType('account.switched')).toEqual([]);
  });

  it('ends weekly when every account is weekly-low', async () => {
    const { result, session } = await drive({
      accounts: [account('p', [snapshot(90, 2)]), account('f', [snapshot(90, 1)])],
      segments: [{}],
    });

    expect(result.kind).toBe('weekly');
    expect(session.inputs).toHaveLength(0);
  });
});
