import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ImprovementSchema, type Improvement } from '../events/eventSchema.js';
// Type-only: keeps this module free of a runtime import of stats, which imports it back.
import type { SpecInput } from '../stats/aggregate.js';

/** A spec's improvement as stats, `--json` and `history.json` show it. */
export const ImprovementEntrySchema = ImprovementSchema.extend({
  spec: z.string(),
  id: z.string().min(1),
  /** Marked by an `improvements.reviewed` event (or kept in history.json). */
  reviewed: z.boolean().default(false),
});
export type ImprovementEntry = z.infer<typeof ImprovementEntrySchema>;

/**
 * IMD-15: content, not position — the same finding reported by a later improve session keeps its
 * id and so stays reviewed.
 */
export function improvementId(finding: Pick<Improvement, 'title' | 'files' | 'problem'>): string {
  return createHash('sha256')
    .update(JSON.stringify([finding.title, finding.files, finding.problem]))
    .digest('hex')
    .slice(0, 12);
}

/** IMD-18: findings of each spec's latest `reported` improve session, in their reported order. */
export function improvementEntries(specs: readonly SpecInput[]): ImprovementEntry[] {
  return specs.flatMap(({ name, events }) => {
    let findings: readonly Improvement[] = [];
    const reviewed = new Set<string>();
    for (const e of events) {
      // `failed` and `stopped` sessions keep the earlier findings.
      if (e.t === 'improve.finished' && e.outcome === 'reported') findings = e.improvements;
      if (e.t === 'improvements.reviewed') for (const id of e.improvements) reviewed.add(id);
    }
    return findings.map((finding) => {
      const id = improvementId(finding);
      return { ...finding, spec: name, id, reviewed: reviewed.has(id) };
    });
  });
}
