import { conflictPrompt } from '../archive/conflictPrompt.js';
import type { MergeConflict } from '../archive/closeSpec.js';
import type { Config } from '../config/configSchema.js';
import { finalVerifySteps } from '../verify/verify.js';
import { openClaudeCode } from './claudeCodeSession.js';
import type { CliDeps } from './cliDeps.js';

/**
 * A Claude Code session on this terminal that resolves the conflicted merge and commits it; the
 * checks after it are left to the close (`mergeInto`).
 */
export function conflictResolver(
  repoRoot: string,
  config: Config,
  deps: CliDeps,
): (conflict: MergeConflict) => Promise<void> {
  return async (conflict) => {
    const session = await openClaudeCode(
      {
        repoRoot,
        config,
        command: 'specrun close',
        printHint: 'merge by hand',
        account: undefined,
      },
      deps,
    );
    const checks = finalVerifySteps(config, conflict.projects).map((step) => step.command);
    await session.start([conflictPrompt({ conflict, checks })], {
      cwd: conflict.cwd,
      fallback: `merge by hand (git merge ${conflict.branch}) and run ${conflict.again} again`,
    });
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
): { resolveConflicts?: (conflict: MergeConflict) => Promise<void> } {
  return deps.interactive ? { resolveConflicts: conflictResolver(repoRoot, config, deps) } : {};
}
