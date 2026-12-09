import type { Spec, SpecTask } from '../spec/specSchema.js';
import { topologicalOrder } from '../spec/taskOrder.js';
import type { CumulativeTotals } from '../session/agentSession.js';
import type {
  BlockSource,
  CompleteTaskPayload,
  EventOf,
  SESSION_REASONS,
  SpecrunEvent,
} from './eventSchema.js';

export type TaskStatus = 'todo' | 'done' | 'blocked' | 'interrupted';

export interface TaskBlock {
  reason: string;
  source: BlockSource | 'manual';
  kind: string | null;
}

export interface TaskCompletion {
  payload: CompleteTaskPayload;
  sessionId: string | null;
}

/** What an interrupted task continues with: the agent session, or verifying its completion. */
export type ResumeAt = 'session' | 'verify';

export interface TaskTotals {
  /** Distinct sessions (a session spans several segments). */
  sessions: number;
  turns: number;
  costUsd: number;
  /** Maximum over all segments, not a sum. */
  peakContext: number;
  durationMs: number;
}

/** Where a session id of the task continues: the segment after its latest, the totals so far. */
export interface SessionResume {
  nextSegment: number;
  /** The task's finished segments of that session, summed (the SDK's totals are cumulative). */
  cumulative: CumulativeTotals;
}

export interface TaskState {
  status: TaskStatus;
  /** Session to resume when `interrupted`; null otherwise or when its id was never reported. */
  resumeSessionId: string | null;
  /** Segment number of the next `session.started`: continues the resumed session, else 0. */
  nextSegment: number;
  /** Highest `attempt` of any `session.started` of the task; 0 before the first session. */
  attempts: number;
  /** Payload of the latest `task.completed` before the event that made the task `done`. */
  lastCompleted: CompleteTaskPayload | null;
  commit: string | null;
  /** Why the task is blocked; null unless `blocked`. */
  block: TaskBlock | null;
  /** Git ref holding the work parked when the task was blocked; kept by a manual block. */
  parkedRef: string | null;
  /** Latest `task.completed`; cleared by a commit or a manual `todo` / `done`. */
  completed: TaskCompletion | null;
  /** Latest non-null session id reported for the task. */
  lastSessionId: string | null;
  /** Meaningful when `interrupted`; `session` otherwise. */
  resumeAt: ResumeAt;
  totals: TaskTotals;
  budgetExceeded: boolean;
  /** Per reported session id of the task: its next segment and cumulative totals (DSD-13). */
  sessionsById: Map<string, SessionResume>;
  /** RBD-22: highest `verify.finished.round` of the task + 1; 0 before its first verify. */
  nextVerifyRound: number;
  /** RBD-17: files the latest restore left in conflict; cleared by the task's next session. */
  pendingConflicts: string[];
}

type SessionFinished = EventOf<'session.finished'>;
type SessionStarted = EventOf<'session.started'>;

/** One finished task segment, joined with the `session.started` that opened it. */
export type SessionStats = Omit<SessionFinished, 'v' | 't' | 'runId' | 'scope'> & {
  task: string;
  attempt: number | null;
  model: string | null;
  reason: SessionStarted['reason'] | null;
};

export interface SpecState {
  tasks: Map<string, TaskState>;
  sessions: SessionStats[];
}

interface Accumulator {
  state: TaskState;
  latestCompleted: CompleteTaskPayload | null;
  latestCommit: string | null;
  /** Latest `session.started` after the latest status event, with the id learned since. */
  open: { sessionId: string | null; segment: number } | null;
  /** Decided by the latest session start / completion / restore after the latest status event. */
  resumeAt: ResumeAt;
  started: SessionStarted | null;
  sessionIds: Set<string>;
  anonymousSessions: number;
  /** Highest segment logged per session id, so a resume after a restore picks the next one. */
  latestSegments: Map<string, number>;
}

function emptyState(): TaskState {
  return {
    status: 'todo',
    resumeSessionId: null,
    nextSegment: 0,
    attempts: 0,
    lastCompleted: null,
    commit: null,
    block: null,
    parkedRef: null,
    completed: null,
    lastSessionId: null,
    resumeAt: 'session',
    totals: { sessions: 0, turns: 0, costUsd: 0, peakContext: 0, durationMs: 0 },
    budgetExceeded: false,
    sessionsById: new Map(),
    nextVerifyRound: 0,
    pendingConflicts: [],
  };
}

/** Pure: replays the log in order. Events of tasks not in the spec are ignored for `tasks`. */
export function deriveState(spec: Spec, events: readonly SpecrunEvent[]): SpecState {
  const acc = new Map<string, Accumulator>();
  for (const task of spec.tasks) {
    acc.set(task.id, {
      state: emptyState(),
      latestCompleted: null,
      latestCommit: null,
      open: null,
      resumeAt: 'session',
      started: null,
      sessionIds: new Set(),
      anonymousSessions: 0,
      latestSegments: new Map(),
    });
  }
  const sessions: SessionStats[] = [];

  for (const event of events) {
    const task = eventTask(event);
    if (task === undefined) continue;
    const entry = acc.get(task);
    if (entry === undefined) continue;
    const { state } = entry;
    if ('sessionId' in event && event.sessionId !== null) state.lastSessionId = event.sessionId;
    if (isSessionEvent(event) && event.sessionId !== null) {
      const latest = entry.latestSegments.get(event.sessionId) ?? 0;
      entry.latestSegments.set(event.sessionId, Math.max(latest, event.segment));
    }

    switch (event.t) {
      case 'session.started':
        entry.started = event;
        entry.open = { sessionId: event.sessionId, segment: event.segment };
        entry.resumeAt = 'session';
        state.attempts = Math.max(state.attempts, event.attempt);
        state.pendingConflicts = [];
        break;
      case 'session.identified':
        // RBD-18: the id of the open session, logged before it finishes. Counted only on finish.
        if (entry.open !== null && entry.open.segment === event.segment) {
          entry.open.sessionId ??= event.sessionId;
        }
        break;
      case 'session.finished': {
        const started = entry.started?.segment === event.segment ? entry.started : null;
        sessions.push({
          at: event.at,
          task,
          sessionId: event.sessionId,
          segment: event.segment,
          outcome: event.outcome,
          ...(event.error === undefined ? {} : { error: event.error }),
          turns: event.turns,
          peakContext: event.peakContext,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cacheRead: event.cacheRead,
          cacheWrite: event.cacheWrite,
          costUsd: event.costUsd,
          durationMs: event.durationMs,
          attempt: started?.attempt ?? null,
          model: started?.model ?? null,
          reason: started?.reason ?? null,
        });
        if (event.sessionId === null) entry.anonymousSessions += 1;
        else {
          entry.sessionIds.add(event.sessionId);
          addSegment(state.sessionsById, event.sessionId, event);
        }
        state.totals.turns += event.turns;
        state.totals.costUsd += event.costUsd;
        state.totals.durationMs += event.durationMs;
        state.totals.peakContext = Math.max(state.totals.peakContext, event.peakContext);
        // Logs without `session.identified` learn a new session's id only when it finishes.
        if (entry.open !== null && entry.open.segment === event.segment) {
          entry.open.sessionId ??= event.sessionId;
        }
        break;
      }
      case 'task.completed':
        entry.latestCompleted = event.payload;
        state.completed = { payload: event.payload, sessionId: event.sessionId };
        entry.resumeAt = 'verify';
        break;
      case 'task.restored':
        // The restored work reopens the task even before a session starts on it (RBD-1), and an
        // interrupt right after it continues the task's latest session (RBD-17).
        entry.open ??= openAfterRestore(entry);
        entry.resumeAt = event.mode;
        state.pendingConflicts = event.conflicts;
        break;
      case 'verify.finished':
        state.nextVerifyRound = Math.max(state.nextVerifyRound, event.round + 1);
        break;
      case 'task.committed':
        entry.latestCommit = event.commit;
        setStatus(entry, 'done', null);
        clearWork(state);
        break;
      case 'task.blocked':
        setStatus(entry, 'blocked', {
          reason: event.reason,
          source: event.source,
          kind: event.kind ?? null,
        });
        state.parkedRef = event.parkedRef ?? null;
        break;
      case 'manual.status':
        if (event.status === 'blocked') {
          setStatus(entry, 'blocked', { reason: event.reason, source: 'manual', kind: null });
        } else {
          setStatus(entry, event.status, null);
          clearWork(state);
        }
        break;
      case 'budget.exceeded':
        state.budgetExceeded = true;
        break;
      default:
        break;
    }
  }

  const tasks = new Map<string, TaskState>();
  for (const [id, entry] of acc) {
    const { state, open } = entry;
    state.totals.sessions = entry.sessionIds.size + entry.anonymousSessions;
    // Any session after the latest status event left the task open: the runner records the
    // outcome (commit / block) right after the session, so only a crash or Ctrl-C ends up here.
    if (open !== null) {
      state.status = 'interrupted';
      state.resumeSessionId = open.sessionId;
      state.nextSegment = open.sessionId === null ? 0 : open.segment + 1;
      state.resumeAt = entry.resumeAt;
    }
    tasks.set(id, state);
  }
  return { tasks, sessions };
}

/** The task an event counts for; session events of improve / merge scopes count for none. */
export function eventTask(event: SpecrunEvent): string | undefined {
  if ('scope' in event) return event.scope.kind === 'task' ? event.scope.task : undefined;
  return 'task' in event ? event.task : undefined;
}

function addSegment(
  sessions: Map<string, SessionResume>,
  sessionId: string,
  event: SessionFinished,
): void {
  const known = sessions.get(sessionId);
  const sum = known?.cumulative ?? NO_TOTALS;
  sessions.set(sessionId, {
    nextSegment: Math.max(known?.nextSegment ?? 0, event.segment + 1),
    cumulative: {
      inputTokens: sum.inputTokens + event.inputTokens,
      outputTokens: sum.outputTokens + event.outputTokens,
      cacheRead: sum.cacheRead + event.cacheRead,
      cacheWrite: sum.cacheWrite + event.cacheWrite,
      costUsd: sum.costUsd + event.costUsd,
    },
  });
}

const NO_TOTALS: CumulativeTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  costUsd: 0,
};

function isSessionEvent(
  event: SpecrunEvent,
): event is EventOf<'session.started' | 'session.identified' | 'session.finished'> {
  return (
    event.t === 'session.started' ||
    event.t === 'session.identified' ||
    event.t === 'session.finished'
  );
}

/** The latest session as the open one, so its next segment resumes it; none without an id. */
function openAfterRestore(entry: Accumulator): NonNullable<Accumulator['open']> {
  const sessionId = entry.state.lastSessionId;
  if (sessionId === null) return { sessionId: null, segment: 0 };
  return { sessionId, segment: entry.latestSegments.get(sessionId) ?? 0 };
}

function setStatus(entry: Accumulator, status: TaskStatus, block: TaskBlock | null): void {
  const { state } = entry;
  state.status = status;
  state.block = block;
  state.lastCompleted = status === 'done' ? entry.latestCompleted : null;
  state.commit = status === 'done' ? entry.latestCommit : null;
  entry.open = null;
  entry.resumeAt = 'session';
}

/** A commit or a manual `todo` / `done` settles the task: nothing parked or pending is left. */
function clearWork(state: TaskState): void {
  state.parkedRef = null;
  state.completed = null;
}

export type SessionReason = (typeof SESSION_REASONS)[number];

/** Where a session loop starts: the session to continue (or none), and what it is told next. */
export interface SessionEntry {
  sessionId: string | null;
  segment: number;
  /** Totals the continued session reached so far; null for a fresh one. */
  previous: CumulativeTotals | null;
  attempt: number;
  next: { reason: SessionReason; prompt: string };
}

/** Improve and merge sessions start fresh: no task history to continue. */
export const FRESH_ENTRY: SessionEntry = {
  sessionId: null,
  segment: 0,
  previous: null,
  attempt: 1,
  next: { reason: 'start', prompt: '' },
};

/**
 * DSD-13: `start` begins a new attempt; `resume` continues the interrupted session; `continue`
 * (retry, re-verify fix) continues the task's latest session as the same attempt (RBD-5).
 */
export function resumeEntry(
  task: TaskState,
  how: 'start' | 'resume' | 'continue',
  next: SessionEntry['next'],
): SessionEntry {
  if (how === 'start') {
    return { sessionId: null, segment: 0, previous: null, attempt: task.attempts + 1, next };
  }
  const attempt = Math.max(1, task.attempts);
  const sessionId = how === 'resume' ? task.resumeSessionId : task.lastSessionId;
  if (sessionId === null) return { sessionId, segment: 0, previous: null, attempt, next };
  const known = task.sessionsById.get(sessionId);
  return {
    sessionId,
    segment: how === 'resume' ? task.nextSegment : (known?.nextSegment ?? 0),
    previous: known?.cumulative ?? null,
    attempt,
    next,
  };
}

export interface RunnableOptions {
  retryBlocked: boolean;
}

export type NextAction = 'start' | 'resume' | 're-verify' | 'retry' | 'wait-retry';

const RUNNABLE_ACTIONS: ReadonlySet<NextAction> = new Set([
  'start',
  'resume',
  're-verify',
  'retry',
]);

/** What the next run does with the task (RBD-2); null when it is done. */
export function nextAction(task: TaskState, options: RunnableOptions): NextAction | null {
  switch (task.status) {
    case 'todo':
      return 'start';
    case 'interrupted':
      return task.resumeAt === 'verify' ? 're-verify' : 'resume';
    case 'blocked':
      // Only verification failed and the completed work is parked: verifying it again is safe.
      if (task.block?.source === 'verify' && task.parkedRef !== null && task.completed !== null) {
        return 're-verify';
      }
      return options.retryBlocked ? 'retry' : 'wait-retry';
    case 'done':
      return null;
  }
}

/** Tasks whose needs are all `done` and that still have work, in execution order. */
export function runnableTasks(spec: Spec, state: SpecState, options: RunnableOptions): SpecTask[] {
  const statusOf = (id: string): TaskStatus | undefined => state.tasks.get(id)?.status;
  return topologicalOrder(spec).filter((task) => {
    const current = state.tasks.get(task.id);
    const action = current === undefined ? null : nextAction(current, options);
    return (
      action !== null &&
      RUNNABLE_ACTIONS.has(action) &&
      task.needs.every((need) => statusOf(need) === 'done')
    );
  });
}

/** Lowest phase with a task that is neither `done` nor `blocked`; null when none is left. */
export function lowestOpenPhase(spec: Spec, state: SpecState): number | null {
  let lowest: number | null = null;
  for (const task of spec.tasks) {
    const status = state.tasks.get(task.id)?.status;
    if (status === 'done' || status === 'blocked') continue;
    if (lowest === null || task.phase < lowest) lowest = task.phase;
  }
  return lowest;
}

/** True when every task except `taskId` is `done`: committing it finishes the spec. */
export function isLastOpenTask(spec: Spec, state: SpecState, taskId: string): boolean {
  return spec.tasks.every(
    (task) => task.id === taskId || state.tasks.get(task.id)?.status === 'done',
  );
}
