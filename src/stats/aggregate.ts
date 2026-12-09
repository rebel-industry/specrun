import { createHash } from 'node:crypto';
import { SIZE_NAMES, type Size, type SizeName } from '../config/configSchema.js';
import type {
  Deviation,
  EventOf,
  ImproveStats,
  PlanMetrics,
  SpecrunEvent,
} from '../events/eventSchema.js';
import type { SpecState } from '../events/taskState.js';
import { IMPLICIT_ACCOUNT } from '../accounts/accounts.js';
import type {
  AccountSummary,
  ImproveSummary,
  MergeSummary,
  PlanningSummary,
  VerifySummary,
} from './jsonOutput.js';
import type { Spec } from '../spec/specSchema.js';

/** SRD-11: fewer samples than this give no suggestion. */
export const MIN_CALIBRATION_SAMPLES = 3;

export interface SpecInput {
  name: string;
  spec: Spec;
  state: SpecState;
  events: readonly SpecrunEvent[];
}

export interface TaskSample {
  spec: string;
  task: string;
  model: string;
  size: string;
  turns: number;
  costUsd: number;
  peakContext: number;
  sessions: number;
  verifyRounds: number;
  deviations: number;
  budgetExceeded: boolean;
}

/** One sample per task that reached `done`: totals over all its segments. */
export function taskSamples(specs: readonly SpecInput[]): TaskSample[] {
  return specs.flatMap(({ name, spec, state, events }) =>
    spec.tasks.flatMap((task): TaskSample[] => {
      const s = state.tasks.get(task.id);
      if (s?.status !== 'done') return [];
      return [
        {
          spec: name,
          task: task.id,
          model: task.model,
          size: task.size,
          turns: s.totals.turns,
          costUsd: s.totals.costUsd,
          peakContext: s.totals.peakContext,
          sessions: s.totals.sessions,
          verifyRounds: events.filter((e) => e.t === 'verify.finished' && e.task === task.id)
            .length,
          deviations: s.lastCompleted?.deviations.length ?? 0,
          budgetExceeded: s.budgetExceeded,
        },
      ];
    }),
  );
}

/** PLD-8: latest event per session id (a resumed session's transcript covers all of it). */
export function planningSummary(events: readonly SpecrunEvent[]): PlanningSummary | null {
  const latest = new Map<string, PlanMetrics>();
  for (const e of events) {
    if (e.t !== 'plan.session') continue;
    if (e.metrics === null) latest.delete(e.sessionId);
    else latest.set(e.sessionId, e.metrics);
  }
  if (latest.size === 0) return null;
  const total: PlanningSummary = {
    sessions: latest.size,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    peakContext: 0,
    subagentTokens: 0,
  };
  for (const m of latest.values()) {
    total.turns += m.turns;
    total.inputTokens += m.inputTokens;
    total.outputTokens += m.outputTokens;
    total.cacheRead += m.cacheRead;
    total.cacheWrite += m.cacheWrite;
    total.peakContext = Math.max(total.peakContext, m.peakContext);
    const s = m.subagents;
    total.subagentTokens += s.inputTokens + s.outputTokens + s.cacheRead + s.cacheWrite;
  }
  return total;
}

type SessionFinished = EventOf<'session.finished'>;

function emptySummary(): ImproveSummary {
  return {
    sessions: 0,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    peakContext: 0,
    costUsd: 0,
  };
}

function addSegment(total: ImproveSummary, e: ImproveStats): void {
  total.turns += e.turns;
  total.inputTokens += e.inputTokens;
  total.outputTokens += e.outputTokens;
  total.cacheRead += e.cacheRead;
  total.cacheWrite += e.cacheWrite;
  total.peakContext = Math.max(total.peakContext, e.peakContext);
  total.costUsd += e.costUsd;
}

/**
 * DSD-15: improve-scope `session.finished` events (sessions = distinct session ids, an anonymous
 * segment counts as one) plus legacy `improve.finished` with stats whose session has no such event.
 * Null when the log has none.
 */
export function improveSummary(events: readonly SpecrunEvent[]): ImproveSummary | null {
  const total = emptySummary();
  const sessions = new Set<string>();
  const covered = new Set<string>();
  for (const e of events) {
    if (e.t !== 'session.finished' || e.scope.kind !== 'improve') continue;
    sessions.add(e.sessionId ?? `anonymous:${e.runId}:${e.segment}`);
    if (e.sessionId !== null) covered.add(e.sessionId);
    addSegment(total, e);
  }
  total.sessions = sessions.size;
  for (const e of events) {
    if (e.t !== 'improve.finished' || e.stats === null) continue;
    if (e.sessionId !== null && covered.has(e.sessionId)) continue;
    total.sessions += 1;
    addSegment(total, e.stats);
  }
  return total.sessions === 0 ? null : total;
}

/**
 * DSD-15: merge-scope `session.finished` events of the live specs' logs. A merge segment is copied
 * into every spec log, so segments are deduped by run, session and segment.
 */
export function mergeSummary(logs: readonly (readonly SpecrunEvent[])[]): MergeSummary | null {
  const total = emptySummary();
  const segments = new Set<string>();
  const sessions = new Set<string>();
  for (const events of logs) {
    for (const e of events) {
      if (e.t !== 'session.finished' || e.scope.kind !== 'merge') continue;
      const session = `${e.runId}:${e.sessionId ?? 'anonymous'}`;
      const key = `${session}:${e.segment}`;
      if (segments.has(key)) continue;
      segments.add(key);
      sessions.add(e.sessionId === null ? key : session);
      addSegment(total, e as SessionFinished);
    }
  }
  total.sessions = sessions.size;
  return total.sessions === 0 ? null : total;
}

export interface DeviationEntry {
  spec: string;
  task: string;
  kind: Deviation['kind'];
  decision: string | null;
  what: string;
  why: string;
  question: { text: string; options: string[]; chosen: string } | null;
  /** Marked by `specrun review` (a `deviations.reviewed` event, or history.json). */
  reviewed: boolean;
}

/**
 * Content, not position: a task done again that reports the same deviation stays reviewed, and
 * archived entries (history.json has no events) are matched the same way.
 */
export function deviationId(
  e: Pick<DeviationEntry, 'task' | 'kind' | 'decision' | 'what' | 'why'>,
): string {
  return createHash('sha256')
    .update(JSON.stringify([e.task, e.kind, e.decision, e.what, e.why]))
    .digest('hex')
    .slice(0, 12);
}

/** Deviations of done tasks and of blocked ones (their latest `task.completed`), in spec order. */
export function deviationEntries(specs: readonly SpecInput[]): DeviationEntry[] {
  return specs.flatMap(({ name, spec, state, events }) => {
    const reviewed = new Set<string>();
    for (const e of events) {
      if (e.t !== 'deviations.reviewed') continue;
      for (const d of e.deviations) reviewed.add(`${d.task}\0${d.id}`);
    }
    return spec.tasks.flatMap((task) => {
      const s = state.tasks.get(task.id);
      // Done tasks keep their payload in state; for blocked ones it is the latest task.completed.
      let deviations: Deviation[] = [];
      if (s?.status === 'done') {
        deviations = s.lastCompleted?.deviations ?? [];
      } else if (s?.status === 'blocked') {
        for (const e of events) {
          if (e.t === 'task.completed' && e.task === task.id) deviations = e.payload.deviations;
        }
      }
      return deviations.map((d) => {
        const entry = {
          spec: name,
          task: task.id,
          kind: d.kind,
          decision: d.decision ?? null,
          what: d.what,
          why: d.why,
          question: d.question ?? null,
        };
        return { ...entry, reviewed: reviewed.has(`${task.id}\0${deviationId(entry)}`) };
      });
    });
  });
}

type Timing = Omit<VerifySummary, 'sessionMs' | 'steps'>;

function timing(durations: readonly number[], failed: number): Timing {
  return {
    runs: durations.length,
    failed,
    sumMs: durations.reduce((a, b) => a + b, 0),
    p50Ms: percentile(durations, 50),
    p90Ms: percentile(durations, 90),
    maxMs: Math.max(0, ...durations),
  };
}

/** Every verify round of the log, overall and per step; null without any. */
export function verifySummary(events: readonly SpecrunEvent[]): VerifySummary | null {
  const rounds = events.filter((e): e is EventOf<'verify.finished'> => e.t === 'verify.finished');
  if (rounds.length === 0) return null;
  const steps = new Map<string, { durations: number[]; failed: number; flaky: number }>();
  for (const round of rounds) {
    for (const step of round.steps) {
      const entry = steps.get(step.name) ?? { durations: [], failed: 0, flaky: 0 };
      entry.durations.push(step.durationMs);
      if (!step.ok) entry.failed += 1;
      else if (step.rerun) entry.flaky += 1;
      steps.set(step.name, entry);
    }
  }
  const sessionMs = events.reduce(
    (sum, e) => sum + (isTaskSessionFinished(e) ? e.durationMs : 0),
    0,
  );
  return {
    ...timing(
      rounds.map((r) => r.durationMs),
      rounds.filter((r) => !r.ok).length,
    ),
    sessionMs,
    steps: [...steps].map(([name, s]) => ({
      name,
      ...timing(s.durations, s.failed),
      flaky: s.flaky,
    })),
  };
}

/** MAD-12: what each account did in one spec, in the order accounts first appear in the log. */
export function accountSummary(events: readonly SpecrunEvent[]): AccountSummary[] {
  const accounts = new Map<string, AccountSummary>();
  for (const e of events) {
    if (!isTaskSessionFinished(e)) continue;
    const name = e.account ?? IMPLICIT_ACCOUNT;
    const entry = accounts.get(name) ?? { account: name, segments: 0, turns: 0, costUsd: 0 };
    entry.segments += 1;
    entry.turns += e.turns;
    entry.costUsd += e.costUsd;
    accounts.set(name, entry);
  }
  return [...accounts.values()];
}

/** DSD-8: improve and merge sessions are not counted as task work. */
function isTaskSessionFinished(e: SpecrunEvent): e is EventOf<'session.finished'> {
  return e.t === 'session.finished' && e.scope.kind === 'task';
}

/** Nearest-rank percentile, p in 0..100; 0 for no values. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1] ?? 0;
}

export type GroupDimension = 'task' | 'model' | 'size' | 'spec';

export interface Distribution {
  sum: number;
  p50: number;
  p90: number;
}

export interface GroupStats {
  key: string;
  count: number;
  turns: Distribution;
  costUsd: Distribution;
  peakContext: Distribution;
  budgetExceeded: number;
}

function distribution(values: number[]): Distribution {
  return {
    sum: values.reduce((a, b) => a + b, 0),
    p50: percentile(values, 50),
    p90: percentile(values, 90),
  };
}

/** Sizes smallest first, unknown ones (an archived spec's) after them alphabetically. */
function compareSizes(a: string, b: string): number {
  const rank = (size: string): number => {
    const index = (SIZE_NAMES as readonly string[]).indexOf(size);
    return index === -1 ? SIZE_NAMES.length : index;
  };
  return rank(a) - rank(b) || a.localeCompare(b);
}

function keyOf(sample: TaskSample, by: GroupDimension): string {
  return by === 'task' ? `${sample.spec}/${sample.task}` : sample[by];
}

export function groupStats(samples: readonly TaskSample[], by: GroupDimension): GroupStats[] {
  const groups = new Map<string, TaskSample[]>();
  for (const sample of samples) {
    const key = keyOf(sample, by);
    groups.set(key, [...(groups.get(key) ?? []), sample]);
  }
  return [...groups]
    .sort(([a], [b]) => (by === 'size' ? compareSizes(a, b) : a.localeCompare(b)))
    .map(([key, items]) => ({
      key,
      count: items.length,
      turns: distribution(items.map((i) => i.turns)),
      costUsd: distribution(items.map((i) => i.costUsd)),
      peakContext: distribution(items.map((i) => i.peakContext)),
      budgetExceeded: items.filter((i) => i.budgetExceeded).length,
    }));
}

export interface CalibrationRow {
  model: string;
  size: string;
  n: number;
  /** The configured expectation; `compactAt` is no calibration value and stays out. */
  current: Pick<Size, 'turns' | 'usd'> | null;
  /** null while `n` is below the minimum. */
  suggestion: { turns: [number, number]; usd: number } | null;
}

export function calibrate(
  samples: readonly TaskSample[],
  sizes: Readonly<Record<SizeName, Size>>,
): CalibrationRow[] {
  const groups = new Map<string, TaskSample[]>();
  for (const sample of samples) {
    const key = `${sample.model}|${sample.size}`;
    groups.set(key, [...(groups.get(key) ?? []), sample]);
  }
  return [...groups.values()]
    .map((items): CalibrationRow => {
      const first = items[0] as TaskSample;
      const turns = items.map((i) => i.turns);
      const size = (sizes as Record<string, Size | undefined>)[first.size];
      return {
        model: first.model,
        size: first.size,
        n: items.length,
        current: size === undefined ? null : { turns: size.turns, usd: size.usd },
        suggestion:
          items.length < MIN_CALIBRATION_SAMPLES
            ? null
            : {
                turns: [percentile(turns, 10), percentile(turns, 90)],
                usd: percentile(
                  items.map((i) => i.costUsd),
                  90,
                ),
              },
      };
    })
    .sort((a, b) => a.model.localeCompare(b.model) || compareSizes(a.size, b.size));
}
