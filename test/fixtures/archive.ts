import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import type { HistorySchema } from '../../src/archive/history.js';

/** The outcome of a spec `old` shelved by `specrun shelve`. */
export const SHELVED = {
  kind: 'shelved',
  shelvedAt: '2026-01-01T09:00:00.000Z',
  reason: 'not now',
  branch: 'specrun/old',
  remote: 'origin',
  tip: 'abcdef1234',
} as const;

/** `specrun/specs/archive/<spec>/history.json` with one done task `OLD-1`, the given deviations and outcome. */
export function writeArchivedHistory(
  root: string,
  spec: string,
  // As written to disk: entries may lack `reviewed`, like history.json files from before reviews.
  deviations: z.input<typeof HistorySchema>['deviations'] = [],
  outcome?: z.input<typeof HistorySchema>['outcome'],
  projects?: string[],
  archivedAt = '2026-01-01T09:00:00.000Z',
): void {
  const dir = join(root, 'specrun', 'specs', 'archive', spec);
  mkdirSync(dir, { recursive: true });
  const history: z.input<typeof HistorySchema> = {
    version: 1,
    spec,
    title: spec,
    archivedAt,
    commit: 'abcdef1234',
    ...(outcome === undefined ? {} : { outcome }),
    ...(projects === undefined ? {} : { projects }),
    samples: [
      {
        spec,
        task: 'OLD-1',
        model: 'strong',
        size: 'L',
        turns: 50,
        costUsd: 2,
        peakContext: 90_000,
        sessions: 1,
        verifyRounds: 1,
        deviations: deviations.length,
        budgetExceeded: false,
      },
    ],
    deviations,
  };
  writeFileSync(join(dir, 'history.json'), JSON.stringify(history));
}
