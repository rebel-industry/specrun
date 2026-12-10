import type { Config } from '../config/configSchema.js';
import { readEvents } from '../events/eventStore.js';
import { deriveState } from '../events/taskState.js';
import { loadSpec } from '../spec/loadSpec.js';
import type { CliDeps } from './cliDeps.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { askYes } from './prompter.js';
import { dirtyWorkspaces, workspaceName } from './reviewCommit.js';
import { settle, type SettleInput } from './settle.js';
import { stamped } from './stamped.js';

/** `specs`: the spec of `run <spec>`, or every spec of `run --all`. */
export interface AfterRunInput extends Omit<SettleInput, 'reviewQuestion'> {
  close: () => Promise<void>;
  /** The close command the user would type, for hints. */
  closeCommand: string;
}

/** Tasks of `specs` that are not done, from each spec's Spec workspace. */
export function openTasks(repoRoot: string, config: Config, specs: readonly string[]): number {
  let open = 0;
  for (const name of specs) {
    const files = specWorkspace({ repoRoot, config }, name);
    const { spec } = loadSpec(files.path, config, name);
    const state = deriveState(spec, readEvents(files.eventsFile).events);
    open += spec.tasks.filter((task) => state.tasks.get(task.id)?.status !== 'done').length;
  }
  return open;
}

/**
 * SRD-33: after a run that finished every task, on a terminal — reviews and runs until nothing is
 * left (SRD-46), then close.
 */
export async function afterRun(input: AfterRunInput, deps: CliDeps): Promise<void> {
  const reviewQuestion = 'Run specrun review on the finished specs?';
  if (!(await settle({ ...input, reviewQuestion }, deps))) return;

  const left = await dirtyWorkspaces(input);
  if (left.length > 0) {
    const where = left.map((path) => workspaceName(input.repoRoot, path)).join(', ');
    deps.stdout(
      stamped(
        deps.now(),
        `Not offering ${input.closeCommand}: uncommitted changes in ${where} — ` +
          'commit or stash them first.\n',
      ),
    );
    return;
  }
  if (!(await askYes(deps, 'Run specrun close on the finished specs?'))) return;
  await input.close();
}

/** Every task of every spec done — the condition for the questions at all. */
export function allDone(repoRoot: string, config: Config, specs: readonly string[]): boolean {
  return specs.length > 0 && openTasks(repoRoot, config, specs) === 0;
}
