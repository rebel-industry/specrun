import { join } from 'node:path';
import { proposedAdrsOf } from '../adr/proposedAdrs.js';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { EVENTS_FILE, readEvents } from '../events/eventStore.js';
import { deriveState, runnableTasks, type TaskStatus } from '../events/taskState.js';
import { improvementEntries } from '../improve/improvements.js';
import { loadSpec } from '../spec/loadSpec.js';
import { deviationEntries } from '../stats/aggregate.js';

/** What keeps a spec from being closed (SRD-46). */
export interface RemainingWork {
  spec: string;
  unfinished: { id: string; status: TaskStatus }[];
  /** Tasks are left, but only a run with `--retry-blocked` would start one. */
  retryBlocked: boolean;
  /** Not marked by a review yet. */
  deviations: number;
  improvements: number;
  proposedAdrs: string[];
}

/** Findings of specs no review settled. */
export interface Unreviewed {
  deviations: number;
  improvements: number;
}

/** Reads the spec under `root` — the checkout or worktree with its live copy. */
export function remainingWork(root: string, config: Config, name: string): RemainingWork {
  const { spec, dir } = loadSpec(root, config, name);
  const { events } = readEvents(join(dir, EVENTS_FILE));
  const state = deriveState(spec, events);
  const input = { name, spec, state, events };
  const unfinished = spec.tasks
    .map((task) => ({ id: task.id, status: state.tasks.get(task.id)?.status ?? 'todo' }))
    .filter((task) => task.status !== 'done');
  return {
    spec: name,
    unfinished,
    retryBlocked:
      unfinished.length > 0 && runnableTasks(spec, state, { retryBlocked: false }).length === 0,
    deviations: deviationEntries([input]).filter((e) => !e.reviewed).length,
    improvements: improvementEntries([input]).filter((e) => !e.reviewed).length,
    proposedAdrs: proposedAdrsOf(root, config, [name]),
  };
}

export function needsReview(work: RemainingWork): boolean {
  return work.deviations > 0 || work.improvements > 0 || work.proposedAdrs.length > 0;
}

export function isSettled(work: RemainingWork): boolean {
  return work.unfinished.length === 0 && !needsReview(work);
}

export function unfinishedCount(works: readonly RemainingWork[]): number {
  return works.reduce((sum, work) => sum + work.unfinished.length, 0);
}

export function unreviewedOf(works: readonly Unreviewed[]): Unreviewed {
  return {
    deviations: works.reduce((sum, work) => sum + work.deviations, 0),
    improvements: works.reduce((sum, work) => sum + work.improvements, 0),
  };
}

export function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** `3 deviations`, `1 improvement`, `1 proposed ADR`; zero parts are left out. */
export function reviewParts(works: readonly RemainingWork[]): string[] {
  const { deviations, improvements } = unreviewedOf(works);
  // One ADR may belong to several specs.
  const adrs = new Set(works.flatMap((work) => work.proposedAdrs)).size;
  return [
    ...(deviations > 0 ? [counted(deviations, 'deviation')] : []),
    ...(improvements > 0 ? [counted(improvements, 'improvement')] : []),
    ...(adrs > 0 ? [counted(adrs, 'proposed ADR')] : []),
  ];
}

function unreviewedParts({ deviations, improvements }: Unreviewed): string[] {
  return [
    ...(deviations > 0 ? [counted(deviations, 'unreviewed deviation')] : []),
    ...(improvements > 0 ? [counted(improvements, 'unreviewed improvement')] : []),
  ];
}

/** Everything left, e.g. `2 unfinished tasks, 1 unreviewed deviation`; empty when settled. */
export function describeRemaining(work: RemainingWork): string {
  const { unfinished, proposedAdrs } = work;
  return [
    ...(unfinished.length > 0 ? [counted(unfinished.length, 'unfinished task')] : []),
    ...unreviewedParts(work),
    ...(proposedAdrs.length > 0 ? [counted(proposedAdrs.length, 'proposed ADR')] : []),
  ].join(', ');
}

/** The command that takes the spec a step closer to being closed; null when it is settled. */
export function nextCommand(work: RemainingWork): string | null {
  if (work.unfinished.length > 0) {
    return `specrun run ${work.spec}${work.retryBlocked ? ' --retry-blocked' : ''}`;
  }
  return needsReview(work) ? `specrun review ${work.spec}` : null;
}

/** The next step only, with the command for it; null when the spec is settled. */
export function notClosingLine(work: RemainingWork): string | null {
  const command = nextCommand(work);
  if (command === null) return null;
  const { unfinished } = work;
  const what =
    unfinished.length > 0
      ? `${counted(unfinished.length, 'unfinished task')}${work.retryBlocked ? ' (blocked)' : ''}`
      : describeRemaining(work);
  return `Not closing ${work.spec}: ${what} — ${command}`;
}

/**
 * Refuses to merge specs with findings no review settled, unless `force`. Returns the totals (for
 * the warning of a forced close). Proposed ADRs have their own refusal (`refuseProposedAdrs`).
 */
export function refuseUnreviewed(
  found: readonly (Unreviewed & { spec: string })[],
  options: { force: boolean; otherwise: string },
): Unreviewed {
  const total = unreviewedOf(found);
  const left = found.filter((entry) => unreviewedParts(entry).length > 0);
  if (options.force || left.length === 0) return total;
  const specs = left.map((entry) => entry.spec);
  throw new SpecrunError(
    'spec-invalid',
    `Cannot close ${specs.join(', ')}: ${unreviewedParts(total).join(', ')}`,
    [`Run \`specrun review ${specs.join(' ')}\` first, ${options.otherwise}.`],
  );
}

/** The warning line of a close with --force; null when everything was reviewed. */
export function unreviewedWarning({ deviations, improvements }: Unreviewed): string | null {
  const parts = [
    ...(deviations > 0 ? [counted(deviations, 'deviation')] : []),
    ...(improvements > 0 ? [counted(improvements, 'improvement')] : []),
  ];
  return parts.length === 0 ? null : `warning: closing with ${parts.join(' and ')} unreviewed`;
}
