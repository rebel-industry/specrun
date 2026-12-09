import { describe, expect, it } from 'vitest';
import type { Spec, SpecTask } from '../spec/specSchema.js';
import type {
  CompleteTaskPayload,
  EventOf,
  NewEvent,
  SessionScope,
  SpecrunEvent,
} from './eventSchema.js';
import { parseEvents } from './eventStore.js';
import {
  deriveState,
  isLastOpenTask,
  lowestOpenPhase,
  FRESH_ENTRY,
  nextAction,
  resumeEntry,
  runnableTasks,
  type TaskState,
} from './taskState.js';

function task(id: string, phase: number, needs: string[] = []): SpecTask {
  return { id, title: id, phase, needs, model: 'default', size: 'S' };
}

const spec: Spec = {
  title: 'Demo',
  tasks: [task('A-1', 1), task('A-2', 1, ['A-1']), task('A-3', 2, ['A-2'])],
};

function log(...events: NewEvent[]): SpecrunEvent[] {
  return events.map(
    (event, i) =>
      ({
        ...event,
        v: 1,
        at: new Date(Date.UTC(2026, 10, 9, 0, i)).toISOString(),
        runId: 'r',
      }) as SpecrunEvent,
  );
}

function started(
  taskId: string,
  sessionId: string | null,
  segment: number,
  reason: EventOf<'session.started'>['reason'] = 'start',
): NewEvent {
  return {
    t: 'session.started',
    scope: { kind: 'task', task: taskId },
    sessionId,
    segment,
    attempt: 1,
    model: 'opus',
    reason,
    prompt: { protocol: 100, spec: 200, brief: 300, deps: 0 },
  };
}

function finished(
  taskId: string,
  sessionId: string | null,
  segment: number,
  stats: { turns: number; peakContext: number; costUsd: number } = {
    turns: 10,
    peakContext: 30_000,
    costUsd: 0.5,
  },
  outcome: EventOf<'session.finished'>['outcome'] = 'completed',
): NewEvent {
  return {
    t: 'session.finished',
    scope: { kind: 'task', task: taskId },
    sessionId,
    segment,
    outcome,
    ...stats,
    inputTokens: 100,
    outputTokens: 2_000,
    cacheRead: 100_000,
    cacheWrite: 20_000,
    durationMs: 60_000,
  };
}

function payload(summary: string): CompleteTaskPayload {
  return { summary, commitMessage: `feat: ${summary}`, notes: [], deviations: [] };
}

function completed(taskId: string, summary: string): NewEvent {
  return { t: 'task.completed', task: taskId, sessionId: 's1', payload: payload(summary) };
}

function committed(taskId: string, commit: string): NewEvent {
  return {
    t: 'task.committed',
    task: taskId,
    commit,
    filesChanged: 1,
    insertions: 1,
    deletions: 0,
  };
}

function blocked(taskId: string, reason: string): NewEvent {
  return { t: 'task.blocked', task: taskId, reason, source: 'verify' };
}

function blockedBy(
  taskId: string,
  source: EventOf<'task.blocked'>['source'],
  extra: { kind?: string; parkedRef?: string } = {},
): NewEvent {
  return { t: 'task.blocked', task: taskId, reason: `${source} failed`, source, ...extra };
}

function manual(taskId: string, status: EventOf<'manual.status'>['status']): NewEvent {
  return { t: 'manual.status', task: taskId, status, reason: 'lorem ipsum' };
}

function restored(taskId: string, mode: EventOf<'task.restored'>['mode']): NewEvent {
  return { t: 'task.restored', task: taskId, parkedRef: 'refs/parked/A-1', mode, conflicts: [] };
}

function restoredWith(taskId: string, conflicts: string[]): NewEvent {
  return {
    t: 'task.restored',
    task: taskId,
    parkedRef: `refs/parked/${taskId}`,
    mode: 'session',
    conflicts,
  };
}

function verified(taskId: string, round: number, ok: boolean): NewEvent {
  return {
    t: 'verify.finished',
    task: taskId,
    round,
    ok,
    durationMs: 12_000,
    steps: [{ name: 'test', ok, durationMs: 12_000 }],
    log: `.specrun/logs/${taskId}-verify-${round}-3f9a2c1.log`,
    tree: '3f9a2c1d8e',
  };
}

function stateOf(events: SpecrunEvent[], id = 'A-1') {
  const state = deriveState(spec, events).tasks.get(id);
  if (state === undefined) throw new Error(`no state for ${id}`);
  return state;
}

describe('deriveState', () => {
  it('starts every task as todo', () => {
    expect(stateOf([])).toMatchObject({
      status: 'todo',
      resumeSessionId: null,
      nextSegment: 0,
      attempts: 0,
      lastCompleted: null,
      commit: null,
    });
  });

  it('marks a task done on commit', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0),
        completed('A-1', 'did it'),
        committed('A-1', 'c1'),
      ),
    );
    expect(state).toMatchObject({
      status: 'done',
      commit: 'c1',
      resumeSessionId: null,
      attempts: 1,
    });
    expect(state.lastCompleted?.summary).toBe('did it');
  });

  it('marks a task blocked with its reason', () => {
    const state = stateOf(
      log(started('A-1', null, 0), finished('A-1', 's1', 0), blocked('A-1', 'red')),
    );
    expect(state).toMatchObject({
      status: 'blocked',
      block: { reason: 'red', source: 'verify', kind: null },
      commit: null,
    });
  });

  it('lets a manual status override a commit', () => {
    const events = log(started('A-1', null, 0), finished('A-1', 's1', 0), committed('A-1', 'c1'), {
      t: 'manual.status',
      task: 'A-1',
      status: 'todo',
      reason: 'redo',
    });
    expect(stateOf(events)).toMatchObject({ status: 'todo', commit: null, lastCompleted: null });
  });

  it('reports a started session without a finish as interrupted', () => {
    const state = stateOf(log(started('A-1', 's1', 0, 'start')));
    expect(state).toMatchObject({ status: 'interrupted', resumeSessionId: 's1', nextSegment: 1 });
  });

  it('cannot resume a session whose id was never reported', () => {
    const state = stateOf(log(started('A-1', null, 0)));
    expect(state).toMatchObject({ status: 'interrupted', resumeSessionId: null, nextSegment: 0 });
  });

  it('keeps the same session over a verify-fix segment', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0),
        completed('A-1', 'first'),
        started('A-1', 's1', 1, 'verify-fix'),
      ),
    );
    expect(state).toMatchObject({ status: 'interrupted', resumeSessionId: 's1', nextSegment: 2 });
  });

  it('reports a finished session that left the task open as interrupted', () => {
    const state = stateOf(
      log(started('A-1', null, 0), finished('A-1', 's1', 0, undefined, 'limit')),
    );
    expect(state).toMatchObject({ status: 'interrupted', resumeSessionId: 's1', nextSegment: 1 });
  });

  it('ignores sessions before the latest status event', () => {
    const state = stateOf(
      log(
        started('A-1', 's1', 0),
        blocked('A-1', 'crashed'),
        started('A-1', 's2', 0),
        blocked('A-1', 'again'),
      ),
    );
    expect(state).toMatchObject({ status: 'blocked', resumeSessionId: null, nextSegment: 0 });
  });

  it('sums totals over all segments and sessions', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0, { turns: 10, peakContext: 40_000, costUsd: 0.5 }),
        started('A-1', 's1', 1, 'verify-fix'),
        finished('A-1', 's1', 1, { turns: 5, peakContext: 60_000, costUsd: 0.25 }),
        blocked('A-1', 'red'),
        started('A-1', null, 0),
        finished('A-1', 's2', 0, { turns: 3, peakContext: 20_000, costUsd: 0.1 }),
      ),
    );
    expect(state.totals).toEqual({
      sessions: 2,
      turns: 18,
      costUsd: 0.85,
      peakContext: 60_000,
      durationMs: 180_000,
    });
  });

  it('takes the last completion before the commit as lastCompleted', () => {
    const state = stateOf(
      log(
        completed('A-1', 'first'),
        completed('A-1', 'after verify fix'),
        committed('A-1', 'c1'),
        completed('A-1', 'stray'),
      ),
    );
    // The stray completion has no session after the commit, so the task stays done.
    expect(state.status).toBe('done');
    expect(state.lastCompleted?.summary).toBe('after verify fix');
  });

  it('flags budget overruns and joins session stats with their start', () => {
    const events = log(started('A-1', null, 0), finished('A-1', 's1', 0), {
      t: 'budget.exceeded',
      task: 'A-1',
      size: 'S',
      turns: 99,
      costUsd: 9,
      limit: { turns: 40, usd: 2 },
    });
    const derived = deriveState(spec, events);
    expect(derived.tasks.get('A-1')?.budgetExceeded).toBe(true);
    expect(derived.sessions).toEqual([
      expect.objectContaining({
        task: 'A-1',
        sessionId: 's1',
        model: 'opus',
        reason: 'start',
        attempt: 1,
      }),
    ]);
  });
});

describe('deriveState with improve events', () => {
  it('leaves task state unchanged by improve.finished and improvements.reviewed', () => {
    const work = [
      started('A-1', null, 0),
      finished('A-1', 's1', 0),
      completed('A-1', 'did it'),
      committed('A-1', 'c1'),
    ];
    const improve: NewEvent[] = [
      {
        t: 'improve.finished',
        outcome: 'reported',
        sessionId: 's-improve',
        model: 'opus',
        improvements: [],
        stats: {
          turns: 12,
          peakContext: 50_000,
          inputTokens: 500,
          outputTokens: 2_500,
          cacheRead: 80_000,
          cacheWrite: 7_000,
          costUsd: 1.4,
          durationMs: 300_000,
        },
      },
      { t: 'improvements.reviewed', improvements: ['0123456789ab'] },
    ];
    expect(deriveState(spec, log(...work, ...improve))).toEqual(deriveState(spec, log(...work)));
  });
});

describe('deriveState block, parked work and resume point', () => {
  it.each(['agent', 'verify', 'max-turns', 'protocol', 'error'] as const)(
    'records a block from %s',
    (source) => {
      const state = stateOf(log(blockedBy('A-1', source, { kind: 'test' })));
      expect(state.block).toEqual({ reason: `${source} failed`, source, kind: 'test' });
    },
  );

  it('records a manual block and keeps the parked ref', () => {
    const state = stateOf(
      log(blockedBy('A-1', 'agent', { parkedRef: 'p1' }), manual('A-1', 'blocked')),
    );
    expect(state).toMatchObject({
      status: 'blocked',
      block: { reason: 'lorem ipsum', source: 'manual', kind: null },
      parkedRef: 'p1',
    });
  });

  it('clears block on a later status', () => {
    const state = stateOf(log(blockedBy('A-1', 'agent'), manual('A-1', 'todo')));
    expect(state.block).toBeNull();
  });

  it('sets parkedRef from task.blocked and clears it on commit and manual todo / done', () => {
    const parked = blockedBy('A-1', 'verify', { parkedRef: 'p1' });
    expect(stateOf(log(parked)).parkedRef).toBe('p1');
    expect(stateOf(log(parked, blockedBy('A-1', 'agent'))).parkedRef).toBeNull();
    expect(stateOf(log(parked, committed('A-1', 'c1'))).parkedRef).toBeNull();
    expect(stateOf(log(parked, manual('A-1', 'todo'))).parkedRef).toBeNull();
    expect(stateOf(log(parked, manual('A-1', 'done'))).parkedRef).toBeNull();
  });

  it('tracks the latest completion and session id', () => {
    const events = log(
      started('A-1', null, 0),
      finished('A-1', 's1', 0),
      completed('A-1', 'first'),
      blockedBy('A-1', 'verify', { parkedRef: 'p1' }),
    );
    expect(stateOf(events)).toMatchObject({
      completed: { payload: payload('first'), sessionId: 's1' },
      lastSessionId: 's1',
    });
    const later = stateOf(log(...events, started('A-1', null, 0), finished('A-1', 's2', 0)));
    expect(later.lastSessionId).toBe('s2');
    expect(stateOf(log(...events, committed('A-1', 'c1'))).completed).toBeNull();
    expect(stateOf(log(...events, manual('A-1', 'todo'))).completed).toBeNull();
    expect(stateOf(log(...events, manual('A-1', 'done'))).completed).toBeNull();
  });

  it('resumes at verify after a completion with no status event after it', () => {
    const state = stateOf(
      log(started('A-1', null, 0), finished('A-1', 's1', 0), completed('A-1', 'did it')),
    );
    expect(state).toMatchObject({ status: 'interrupted', resumeAt: 'verify' });
  });

  it('resumes at verify after a lone task.restored in verify mode', () => {
    const state = stateOf(
      log(blockedBy('A-1', 'verify', { parkedRef: 'refs/parked/A-1' }), restored('A-1', 'verify')),
    );
    expect(state).toMatchObject({
      status: 'interrupted',
      resumeAt: 'verify',
      resumeSessionId: null,
      nextSegment: 0,
    });
  });

  it('resumes at session after a lone task.restored in session mode', () => {
    const state = stateOf(log(blockedBy('A-1', 'agent'), restored('A-1', 'session')));
    expect(state).toMatchObject({ status: 'interrupted', resumeAt: 'session' });
  });

  it('resumes the latest session after a lone task.restored (RBD-17)', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0),
        started('A-1', 's1', 1, 'nudge'),
        finished('A-1', 's1', 1, undefined, 'blocked'),
        blockedBy('A-1', 'agent', { parkedRef: 'refs/parked/A-1' }),
        restored('A-1', 'session'),
      ),
    );
    expect(state).toMatchObject({
      status: 'interrupted',
      resumeAt: 'session',
      resumeSessionId: 's1',
      nextSegment: 2,
    });
  });

  it('resumes the id from session.identified when the session never finished (RBD-18)', () => {
    const state = stateOf(
      log(started('A-1', null, 0), {
        t: 'session.identified',
        scope: { kind: 'task', task: 'A-1' },
        sessionId: 's1',
        segment: 0,
      }),
    );
    expect(state).toMatchObject({
      status: 'interrupted',
      resumeSessionId: 's1',
      nextSegment: 1,
      lastSessionId: 's1',
    });
  });

  it('counts a session with session.identified and session.finished once', () => {
    const identified: NewEvent = {
      t: 'session.identified',
      scope: { kind: 'task', task: 'A-1' },
      sessionId: 's1',
      segment: 0,
    };
    const state = stateOf(log(started('A-1', null, 0), identified, finished('A-1', 's1', 0)));
    expect(state.totals.sessions).toBe(1);
    expect(stateOf(log(started('A-1', null, 0), identified)).totals.sessions).toBe(0);
  });

  it('resumes at session after a verify-fix session started', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0),
        completed('A-1', 'first'),
        started('A-1', 's1', 1, 'verify-fix'),
      ),
    );
    expect(state).toMatchObject({ status: 'interrupted', resumeAt: 'session' });
  });
});

describe('deriveState resume position (DSD-13)', () => {
  const resumedTwice = log(
    started('A-1', null, 0),
    finished('A-1', 's1', 0, { turns: 10, peakContext: 40_000, costUsd: 0.5 }, 'limit'),
    started('A-1', 's1', 1, 'limit-resume'),
    finished('A-1', 's1', 1, { turns: 6, peakContext: 50_000, costUsd: 0.25 }, 'limit'),
    started('A-1', 's1', 2, 'limit-resume'),
    finished('A-1', 's1', 2, { turns: 4, peakContext: 60_000, costUsd: 0.125 }, 'blocked'),
    blockedBy('A-1', 'agent'),
    started('A-1', null, 0, 'block-retry'),
    finished('A-1', null, 0, undefined, 'blocked'),
    blockedBy('A-1', 'agent'),
  );

  it('sums the segments and finds the next segment per session id', () => {
    const state = stateOf(resumedTwice);
    expect([...state.sessionsById.keys()]).toEqual(['s1']);
    expect(state.sessionsById.get('s1')).toEqual({
      nextSegment: 3,
      cumulative: {
        inputTokens: 300,
        outputTokens: 6_000,
        cacheRead: 300_000,
        cacheWrite: 60_000,
        costUsd: 0.875,
      },
    });
  });

  it('starts verify rounds at 0 and continues after the highest recorded one', () => {
    expect(stateOf([]).nextVerifyRound).toBe(0);
    const rounds = log(verified('A-1', 0, false), verified('A-1', 1, false));
    expect(stateOf(rounds).nextVerifyRound).toBe(2);
    expect(stateOf(rounds, 'A-2').nextVerifyRound).toBe(0);
  });

  it('keeps the conflicts of a restore until the next session starts', () => {
    const restore = [blockedBy('A-1', 'agent'), restoredWith('A-1', ['src/app.ts'])];
    expect(stateOf(log(...restore)).pendingConflicts).toEqual(['src/app.ts']);
    expect(stateOf(log(...restore, started('A-1', 's1', 0))).pendingConflicts).toEqual([]);
    expect(
      stateOf(log(blockedBy('A-1', 'agent'), restoredWith('A-1', []))).pendingConflicts,
    ).toEqual([]);
  });
});

describe('resumeEntry', () => {
  const next = { reason: 'crash-resume' as const, prompt: 'Continue where you left off.' };

  it('starts a new attempt without a session', () => {
    const state = stateOf(
      log(started('A-1', null, 0), finished('A-1', 's1', 0), manual('A-1', 'todo')),
    );
    expect(resumeEntry(state, 'start', next)).toEqual({
      sessionId: null,
      segment: 0,
      previous: null,
      attempt: 2,
      next,
    });
  });

  it('resumes the interrupted session at its next segment with its totals', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0, undefined, 'limit'),
        started('A-1', 's1', 1),
      ),
    );
    expect(resumeEntry(state, 'resume', next)).toEqual({
      sessionId: 's1',
      segment: 2,
      previous: {
        inputTokens: 100,
        outputTokens: 2_000,
        cacheRead: 100_000,
        cacheWrite: 20_000,
        costUsd: 0.5,
      },
      attempt: 1,
      next,
    });
  });

  it('resumes fresh at segment 0 when the interrupted session never reported an id', () => {
    const state = stateOf(log(started('A-1', null, 0)));
    expect(resumeEntry(state, 'resume', next)).toEqual({
      sessionId: null,
      segment: 0,
      previous: null,
      attempt: 1,
      next,
    });
  });

  it('continues the latest session as the same attempt', () => {
    const state = stateOf(
      log(
        started('A-1', null, 0),
        finished('A-1', 's1', 0),
        started('A-1', 's1', 1, 'verify-fix'),
        finished('A-1', 's1', 1, { turns: 5, peakContext: 30_000, costUsd: 0.25 }),
        blockedBy('A-1', 'verify', { parkedRef: 'refs/parked/A-1' }),
      ),
    );
    const retry = { reason: 'block-retry' as const, prompt: 'The verify step test still fails.' };
    expect(resumeEntry(state, 'continue', retry)).toEqual({
      sessionId: 's1',
      segment: 2,
      previous: {
        inputTokens: 200,
        outputTokens: 4_000,
        cacheRead: 200_000,
        cacheWrite: 40_000,
        costUsd: 0.75,
      },
      attempt: 1,
      next: retry,
    });
  });

  it('has a fresh entry for improve and merge sessions', () => {
    expect(FRESH_ENTRY).toEqual({
      sessionId: null,
      segment: 0,
      previous: null,
      attempt: 1,
      next: { reason: 'start', prompt: '' },
    });
  });
});

describe('nextAction', () => {
  const action = (events: SpecrunEvent[], retryBlocked = false): ReturnType<typeof nextAction> =>
    nextAction(stateOf(events), { retryBlocked });
  const verifyBlocked = log(
    started('A-1', null, 0),
    finished('A-1', 's1', 0),
    completed('A-1', 'did it'),
    blockedBy('A-1', 'verify', { parkedRef: 'p1' }),
  );

  it('starts a todo task', () => {
    expect(action([])).toBe('start');
  });

  it('resumes an interrupted session', () => {
    expect(action(log(started('A-1', 's1', 0)))).toBe('resume');
  });

  it('re-verifies an interrupted task that resumes at verify', () => {
    expect(action(log(...verifyBlocked, restored('A-1', 'verify')))).toBe('re-verify');
  });

  it('re-verifies a verify-blocked task with parked work and a completion', () => {
    expect(action(verifyBlocked)).toBe('re-verify');
    expect(action(verifyBlocked, true)).toBe('re-verify');
  });

  it('retries other blocked tasks only with retryBlocked', () => {
    const agentBlocked = log(blockedBy('A-1', 'agent', { parkedRef: 'p1' }));
    expect(action(agentBlocked, true)).toBe('retry');
    expect(action(agentBlocked)).toBe('wait-retry');
    // Verify-blocked without parked work cannot be re-verified.
    expect(action(log(completed('A-1', 'x'), blockedBy('A-1', 'verify')))).toBe('wait-retry');
    expect(action(log(manual('A-1', 'blocked')), true)).toBe('retry');
  });

  it('has nothing to do for a done task', () => {
    const done: TaskState = stateOf(log(committed('A-1', 'c1')));
    expect(nextAction(done, { retryBlocked: true })).toBeNull();
  });
});

describe('deriveState with plan.session', () => {
  it('leaves task state untouched', () => {
    const base: NewEvent[] = [
      started('A-1', null, 0),
      finished('A-1', 's1', 0),
      completed('A-1', 'did it'),
      committed('A-1', 'c1'),
      started('A-2', 's2', 0),
    ];
    const plan: NewEvent = {
      t: 'plan.session',
      sessionId: 'p1',
      resumed: false,
      exitCode: 0,
      metrics: null,
    };
    const without = deriveState(spec, log(...base));
    const withPlan = deriveState(spec, log(plan, ...base.slice(0, 2), plan, ...base.slice(2)));
    expect(withPlan.tasks).toEqual(without.tasks);
    expect(withPlan.sessions.map(({ at: _at, ...rest }) => rest)).toEqual(
      without.sessions.map(({ at: _at, ...rest }) => rest),
    );
  });
});

describe('runnableTasks', () => {
  const ids = (events: SpecrunEvent[], retryBlocked = false): string[] =>
    runnableTasks(spec, deriveState(spec, events), { retryBlocked }).map((t) => t.id);

  it('only offers tasks whose needs are done', () => {
    expect(ids([])).toEqual(['A-1']);
    expect(ids(log(committed('A-1', 'c1')))).toEqual(['A-2']);
  });

  it('offers interrupted tasks', () => {
    expect(ids(log(started('A-1', 's1', 0)))).toEqual(['A-1']);
  });

  it('offers blocked tasks only with retryBlocked', () => {
    const events = log(blocked('A-1', 'red'));
    expect(ids(events)).toEqual([]);
    expect(ids(events, true)).toEqual(['A-1']);
  });

  it('offers a verify-blocked task with parked work without retryBlocked, not an agent-blocked one', () => {
    const work = [started('A-1', null, 0), finished('A-1', 's1', 0), completed('A-1', 'did it')];
    expect(ids(log(...work, blockedBy('A-1', 'verify', { parkedRef: 'p1' })))).toEqual(['A-1']);
    expect(ids(log(...work, blockedBy('A-1', 'agent', { parkedRef: 'p1' })))).toEqual([]);
  });
});

describe('lowestOpenPhase', () => {
  it('skips phases whose tasks are all done or blocked', () => {
    const phase = (events: SpecrunEvent[]): number | null =>
      lowestOpenPhase(spec, deriveState(spec, events));
    expect(phase([])).toBe(1);
    expect(phase(log(committed('A-1', 'c1'), blocked('A-2', 'red')))).toBe(2);
    expect(
      phase(log(committed('A-1', 'c1'), committed('A-2', 'c2'), committed('A-3', 'c3'))),
    ).toBeNull();
  });
});

describe('isLastOpenTask', () => {
  const isLast = (events: SpecrunEvent[], id: string): boolean =>
    isLastOpenTask(spec, deriveState(spec, events), id);

  it('is true only when every other task is done', () => {
    expect(isLast(log(committed('A-1', 'c1'), committed('A-2', 'c2')), 'A-3')).toBe(true);
    expect(isLast(log(committed('A-1', 'c1')), 'A-2')).toBe(false);
  });

  it('is false while another task is blocked', () => {
    expect(isLast(log(committed('A-1', 'c1'), blocked('A-2', 'red')), 'A-3')).toBe(false);
  });
});

describe('session scopes (DSD-7)', () => {
  const withScope = (event: NewEvent, scope: SessionScope): NewEvent =>
    ({ ...event, scope }) as NewEvent;

  it.each<SessionScope>([{ kind: 'improve' }, { kind: 'merge' }])(
    'ignores $kind-scope session events for task state and sessions',
    (scope) => {
      const base = log(committed('A-1', 'c1'));
      const scoped = log(
        committed('A-1', 'c1'),
        withScope(started('A-1', null, 0), scope),
        { t: 'session.identified', scope, sessionId: 's-other', segment: 0 },
        withScope(finished('A-1', 's-other', 0), scope),
      );

      const before = deriveState(spec, base);
      const after = deriveState(spec, scoped);
      expect(after.tasks).toEqual(before.tasks);
      expect(after.sessions).toEqual([]);
    },
  );

  it('folds legacy task lines the same as task-scope events', () => {
    const current = log(started('A-1', null, 0), finished('A-1', 's1', 0));
    const legacyText = current
      .map((event) => {
        if (!('scope' in event) || event.scope.kind !== 'task') return JSON.stringify(event);
        const { scope, ...rest } = event;
        return JSON.stringify({ ...rest, task: scope.task });
      })
      .join('\n');
    const legacy = parseEvents(legacyText, 'events.jsonl').events;

    expect(deriveState(spec, legacy)).toEqual(deriveState(spec, current));
    expect(deriveState(spec, legacy).sessions).toMatchObject([{ task: 'A-1', sessionId: 's1' }]);
  });
});
