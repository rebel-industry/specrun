import type { Config } from '../config/configSchema.js';
import { readEvents } from '../events/eventStore.js';
import { deriveState, runnableTasks } from '../events/taskState.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { listSpecs, loadSpec } from '../spec/loadSpec.js';
import { table } from '../cli/table.js';
import { tally } from './runAll.js';

export interface RunnableSpec {
  spec: string;
  done: number;
  total: number;
  runnable: number;
  /** Only blocked tasks are left to run: `run <spec> --retry-blocked` starts them. */
  retryBlocked: boolean;
}

/** IMD-42: the specs `specrun run <spec>` could start, state read where `status` reads it. */
export function runnableSpecs(repoRoot: string, config: Config): RunnableSpec[] {
  const found: RunnableSpec[] = [];
  for (const name of listSpecs(repoRoot, config)) {
    try {
      const files = specWorkspace({ repoRoot, config }, name);
      const loaded = loadSpec(files.path, config, name);
      const state = deriveState(loaded.spec, readEvents(files.eventsFile).events);
      const { done, total } = tally(loaded, state);
      const plain = runnableTasks(loaded.spec, state, { retryBlocked: false }).length;
      const runnable =
        plain > 0 ? plain : runnableTasks(loaded.spec, state, { retryBlocked: true }).length;
      if (runnable > 0) {
        found.push({ spec: name, done, total, runnable, retryBlocked: plain === 0 });
      }
    } catch {
      // A spec that does not load is `status`'s and `--dry-run`'s to report, not this list's.
    }
  }
  return found;
}

export function runnableSpecLines(specs: readonly RunnableSpec[]): string {
  if (specs.length === 0) return 'Nothing to run\n';
  const rows = specs.map((s) => [
    `${s.spec}${s.retryBlocked ? ' --retry-blocked' : ''}`,
    `${s.done}/${s.total}`,
    `${s.runnable} runnable`,
  ]);
  const indented = table(rows)
    .split('\n')
    .map((line) => `  ${line}`);
  return `${['Ready to run:', ...indented, 'Run one: specrun run <spec>'].join('\n')}\n`;
}
