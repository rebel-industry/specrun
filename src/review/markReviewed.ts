import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveRoot, HISTORY_FILE, type History } from '../archive/history.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import type { Config } from '../config/configSchema.js';
import { createEventStore } from '../events/eventStore.js';
import type { ImprovementEntry } from '../improve/improvements.js';
import { deviationId, type DeviationEntry } from '../stats/aggregate.js';

export interface MarkReviewedInput {
  repoRoot: string;
  config: Config;
  /** Those of `selectDeviations`; archived ones are the objects of `archived`. */
  entries: readonly DeviationEntry[];
  archived: readonly History[];
  /** Those of `selectImprovements`. */
  improvements?: readonly ImprovementEntry[];
  now: () => Date;
}

/**
 * Live specs get a `deviations.reviewed` event (in the worktree copy, like the run's events);
 * archived specs have no log, so their history.json is rewritten. Returns the files written.
 */
export function markReviewed(input: MarkReviewedInput): string[] {
  const { repoRoot, config, now } = input;
  const pending = new Set(input.entries.filter((e) => !e.reviewed));
  const pendingImprovements = new Set((input.improvements ?? []).filter((e) => !e.reviewed));
  const written: string[] = [];

  for (const history of input.archived) {
    const hasDeviations = history.deviations.some((d) => pending.has(d));
    const hasImprovements = history.improvements.some((i) => pendingImprovements.has(i));
    if (!hasDeviations && !hasImprovements) continue;
    const updated: History = {
      ...history,
      deviations: history.deviations.map((d) => (pending.has(d) ? { ...d, reviewed: true } : d)),
      improvements: history.improvements.map((i) =>
        pendingImprovements.has(i) ? { ...i, reviewed: true } : i,
      ),
    };
    for (const d of history.deviations) pending.delete(d);
    for (const i of history.improvements) pendingImprovements.delete(i);
    const file = join(archiveRoot(repoRoot, config), history.spec, HISTORY_FILE);
    writeFileSync(file, `${JSON.stringify(updated, null, 2)}\n`);
    written.push(file);
  }

  const bySpec = new Map<string, DeviationEntry[]>();
  for (const e of pending) bySpec.set(e.spec, [...(bySpec.get(e.spec) ?? []), e]);
  const improvementsBySpec = new Map<string, ImprovementEntry[]>();
  for (const e of pendingImprovements) {
    improvementsBySpec.set(e.spec, [...(improvementsBySpec.get(e.spec) ?? []), e]);
  }
  for (const spec of new Set([...bySpec.keys(), ...improvementsBySpec.keys()])) {
    const file = specWorkspace({ repoRoot, config }, spec).eventsFile;
    // One run id per spec: both events belong to the same review.
    const store = createEventStore({ file, runId: `review-${randomUUID()}`, clock: { now } });
    const entries = bySpec.get(spec) ?? [];
    if (entries.length > 0) {
      store.append({
        t: 'deviations.reviewed',
        deviations: entries.map((e) => ({ task: e.task, id: deviationId(e) })),
      });
    }
    const improvements = improvementsBySpec.get(spec) ?? [];
    if (improvements.length > 0) {
      store.append({ t: 'improvements.reviewed', improvements: improvements.map((i) => i.id) });
    }
    written.push(file);
  }
  return written;
}
