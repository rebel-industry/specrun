import { conflictPrompt } from '../archive/conflictPrompt.js';
import type { MergeConflict } from '../archive/closeSpec.js';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import type { InteractiveRunner } from '../process/run.js';
import { finalVerifySteps } from '../verify/verify.js';
import { accountForSession, type SessionAccountSeams } from './accountsFor.js';
import type { CliDeps } from './cliDeps.js';

/**
 * A Claude Code session on this terminal that resolves the conflicted merge and commits it; the
 * checks after it are left to the close (`mergeInto`).
 */
export function conflictResolver(
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  launch: InteractiveRunner,
  seams: SessionAccountSeams = {},
): (conflict: MergeConflict) => Promise<void> {
  return async (conflict) => {
    const account = await accountForSession(repoRoot, config, undefined, deps, seams);
    const checks = finalVerifySteps(config, conflict.projects).map((step) => step.command);
    const result = await launch('claude', [conflictPrompt({ conflict, checks })], {
      cwd: conflict.cwd,
      env: account.env ?? deps.env,
    });
    if (result.error !== null) {
      throw new SpecrunError('claude-missing', 'Could not start claude to resolve the conflicts', [
        result.error,
        `install Claude Code (https://claude.com/claude-code), or merge by hand ` +
          `(git merge ${conflict.branch}) and run ${conflict.again} again`,
      ]);
    }
  };
}

/**
 * The `resolveConflicts` dep of close / unshelve: only where someone can work with the session;
 * elsewhere a conflict aborts the merge.
 */
export function conflictResolvers(
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  launch: InteractiveRunner,
): { resolveConflicts?: (conflict: MergeConflict) => Promise<void> } {
  return deps.interactive
    ? { resolveConflicts: conflictResolver(repoRoot, config, deps, launch) }
    : {};
}
