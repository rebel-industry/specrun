import { createEventFormatter, improveText, mergeText, type Segment } from '../cli/eventLines.js';
import type { SpecrunEvent } from '../events/eventSchema.js';
import { deriveState, lowestOpenPhase, type SpecState } from '../events/taskState.js';
import {
  IMPROVE_ACTIVITY,
  MERGE_ACTIVITY,
  type RunPhase,
  type RunPlan,
  type RunReporter,
  type WaitingUpdate,
} from '../runner/reporter.js';
import type { Spec } from '../spec/specSchema.js';

export type RowStatus = 'done' | 'running' | 'todo' | 'blocked' | 'interrupted';

export interface TaskRowView {
  id: string;
  title: string;
  status: RowStatus;
  /** Model of the task's latest session; null before its first one. */
  model: string | null;
  turns: number;
  /** Context of the latest turn, only while the task runs. */
  context: number | null;
  costUsd: number;
  /** Why a blocked task is blocked (`agent`, `verify`, `manual`, …); null otherwise. */
  blockSource: string | null;
  /** Dependencies not done yet, for `todo` rows. */
  needs: string[];
}

export interface LogLine {
  id: number;
  at: Date;
  segments: Segment[];
}

export interface UsageView {
  sessionLeft: number | null;
  sessionResetsAt: Date | null;
  weeklyLeft: number | null;
}

export interface AccountUsageView {
  name: string;
  usage: UsageView;
}

/**
 * DSD-16: the improve or the merge session while it runs — from its phase until the next other
 * phase, `improve.finished` or `run.finished`.
 */
export interface SideSessionView {
  kind: 'improve' | 'merge';
  /** `exploring the code of <specs> (<n> deviations)` or `resolving conflicts in <files>` */
  label: string;
  turns: number;
  context: number;
  tool: string | null;
  since: Date;
}

export interface DashboardView {
  /** Null until the runner has loaded the spec from the worktree. */
  title: string | null;
  phaseNumber: number | null;
  done: number;
  total: number;
  /** What the runner does right now; null once the run finished. */
  activity: { label: string; since: Date } | null;
  running: { task: string; since: Date } | null;
  rows: TaskRowView[];
  /** Latest tool call of the running task. */
  tool: string | null;
  /** Null unless the improve or the merge session runs. */
  sideSession: SideSessionView | null;
  /** Latest usage of the active (else the only or latest) account. */
  usage: UsageView | null;
  /** Latest usage per account, in order of first appearance. */
  accounts: AccountUsageView[];
  /** Account of the latest `session.started`; null before the first session. */
  activeAccount: string | null;
  waiting: WaitingUpdate | null;
  /** Milestone lines in order; append-only so Ink's `<Static>` prints each once. */
  log: LogLine[];
}

export interface DashboardStore extends RunReporter {
  snapshot(): DashboardView;
}

function phaseLabel(phase: RunPhase): string {
  switch (phase.kind) {
    case 'worktree':
      return 'creating worktree';
    case 'setup':
      return `setup: ${phase.command}`;
    case 'checkout':
      return `switching to ${phase.branch}`;
    case 'usage':
      return 'checking usage';
    case 'agent':
      return `${phase.task} agent`;
    case 'verify':
      return `${phase.task} verify: ${phase.steps[0] ?? ''}`;
    case 'verify-wait':
      return `${phase.task} waiting to verify (pid ${phase.pid})`;
    case 'verify-step':
      return phase.next === null ? `${phase.task} verify` : `${phase.task} verify: ${phase.next}`;
    case 'commit':
      return `${phase.task} commit`;
    case 'improve':
      return 'improve';
    case 'merge':
      return 'merge';
  }
}

function sideSessionOf(phase: RunPhase, since: Date): SideSessionView | null {
  switch (phase.kind) {
    case 'improve':
      return {
        kind: 'improve',
        label: improveText(phase),
        turns: 0,
        context: 0,
        tool: null,
        since,
      };
    case 'merge':
      return { kind: 'merge', label: mergeText(phase), turns: 0, context: 0, tool: null, since };
    default:
      return null;
  }
}

/** The side session's activity and turn updates carry these instead of a task id. */
const SIDE_ACTIVITIES: ReadonlySet<string> = new Set([IMPROVE_ACTIVITY, MERGE_ACTIVITY]);

function toolText(tool: string, detail: string): string {
  return `${tool}${detail === '' ? '' : ` ${detail}`}`;
}

function usageOf(event: SpecrunEvent): UsageView | null {
  if (event.t !== 'usage.snapshot') return null;
  return {
    sessionLeft: event.sessionLeft,
    sessionResetsAt: event.sessionResetsAt === null ? null : new Date(event.sessionResetsAt),
    weeklyLeft: event.weeklyLeft,
  };
}

/** Pure view model of a run: folds `RunReporter` updates; the clock only stamps phases and logs. */
export function createDashboardStore(options: { now: () => Date }): DashboardStore {
  const { now } = options;
  const formatter = createEventFormatter();
  let spec: Spec | null = null;
  let position: RunPlan['position'] = undefined;
  const events: SpecrunEvent[] = [];
  let state: SpecState | null = null;
  let activity: DashboardView['activity'] = { label: 'starting', since: now() };
  let running: DashboardView['running'] = null;
  let tool: string | null = null;
  let sideSession: SideSessionView | null = null;
  let latestUsage: UsageView | null = null;
  const accountUsage = new Map<string, UsageView>();
  let activeAccount: string | null = null;
  let waiting: WaitingUpdate | null = null;
  const live = new Map<string, { turns: number; context: number }>();
  const models = new Map<string, string>();
  const log: LogLine[] = [];

  const push = (at: Date, segments: Segment[] | null): void => {
    if (segments !== null) log.push({ id: log.length, at, segments });
  };
  const record = (event: SpecrunEvent): void => {
    events.push(event);
    state = null;
    if (event.t === 'session.started' && event.scope.kind === 'task') {
      models.set(event.scope.task, event.model);
    }
    const view = usageOf(event);
    if (view !== null && event.t === 'usage.snapshot') {
      accountUsage.set(event.account ?? 'default', view);
      latestUsage = view;
    }
    if (event.t === 'session.started') activeAccount = event.account ?? 'default';
  };
  const accountViews = (): AccountUsageView[] =>
    [...accountUsage].map(([name, usage]) => ({ name, usage }));
  const currentUsage = (): UsageView | null =>
    (activeAccount === null ? undefined : accountUsage.get(activeAccount)) ?? latestUsage;

  const rowOf = (task: Spec['tasks'][number], current: SpecState): TaskRowView => {
    const taskState = current.tasks.get(task.id);
    const isRunning = running?.task === task.id;
    const turnUpdate = isRunning ? live.get(task.id) : undefined;
    return {
      id: task.id,
      title: task.title,
      status: isRunning ? 'running' : (taskState?.status ?? 'todo'),
      model: models.get(task.id) ?? null,
      turns: turnUpdate?.turns ?? taskState?.totals.turns ?? 0,
      context: turnUpdate?.context ?? null,
      costUsd: taskState?.totals.costUsd ?? 0,
      blockSource: taskState?.status === 'blocked' ? (taskState.block?.source ?? null) : null,
      needs: task.needs.filter((need) => current.tasks.get(need)?.status !== 'done'),
    };
  };

  return {
    plan(plan) {
      // `run --all` plans each spec in turn: the rows start over, the log and usage carry on.
      spec = plan.spec;
      position = plan.position;
      events.length = 0;
      state = null;
      running = null;
      tool = null;
      waiting = null;
      live.clear();
      models.clear();
      formatter.plan(plan.spec);
      for (const event of plan.events) record(event);
    },
    phase(phase) {
      activity = { label: phaseLabel(phase), since: now() };
      waiting = null;
      if (phase.kind !== 'agent') tool = null;
      sideSession = sideSessionOf(phase, now());
      push(now(), formatter.phase(phase));
    },
    event(event) {
      record(event);
      switch (event.t) {
        case 'session.started': {
          // DSD-8: improve and merge sessions don't run a task row.
          const { scope } = event;
          if (scope.kind === 'task' && running?.task !== scope.task) {
            running = { task: scope.task, since: new Date(event.at) };
            live.delete(scope.task);
          }
          waiting = null;
          break;
        }
        case 'task.committed':
        case 'task.blocked':
          if (running?.task === event.task) running = null;
          tool = null;
          break;
        case 'improve.finished':
          sideSession = null;
          activity = null;
          waiting = null;
          break;
        case 'run.finished':
          sideSession = null;
          running = null;
          activity = null;
          tool = null;
          waiting = null;
          break;
        default:
          break;
      }
      push(new Date(event.at), formatter.event(event));
    },
    activity(update) {
      if (SIDE_ACTIVITIES.has(update.task)) {
        if (sideSession !== null) {
          sideSession = { ...sideSession, tool: toolText(update.tool, update.detail) };
        }
        return;
      }
      tool = toolText(update.tool, update.detail);
    },
    turn(update) {
      if (SIDE_ACTIVITIES.has(update.task)) {
        if (sideSession !== null) {
          sideSession = { ...sideSession, turns: update.turns, context: update.context };
        }
        return;
      }
      live.set(update.task, { turns: update.turns, context: update.context });
    },
    waiting(update) {
      waiting = update;
      activity = {
        label: 'waiting',
        since: activity?.label === 'waiting' ? activity.since : now(),
      };
    },
    log(level, message) {
      push(now(), [
        { text: message, tone: level === 'error' ? 'red' : level === 'warn' ? 'yellow' : 'dim' },
      ]);
    },
    snapshot() {
      if (spec === null) {
        return {
          title: null,
          phaseNumber: null,
          done: 0,
          total: 0,
          activity,
          running,
          rows: [],
          tool,
          sideSession,
          usage: currentUsage(),
          accounts: accountViews(),
          activeAccount,
          waiting,
          log: [...log],
        };
      }
      const current = state ?? deriveState(spec, events);
      state = current;
      const rows = spec.tasks.map((task) => rowOf(task, current));
      return {
        title:
          position === undefined
            ? spec.title
            : `${spec.title} (spec ${position.index}/${position.total})`,
        phaseNumber: lowestOpenPhase(spec, current),
        done: rows.filter((row) => row.status === 'done').length,
        total: rows.length,
        activity,
        running,
        rows,
        tool,
        sideSession,
        usage: currentUsage(),
        accounts: accountViews(),
        activeAccount,
        waiting,
        log: [...log],
      };
    },
  };
}
