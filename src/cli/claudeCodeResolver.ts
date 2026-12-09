import type { Config } from '../config/configSchema.js';
import { conflictPrompt } from '../merge/conflictPrompt.js';
import type { Resolver } from '../merge/resolver.js';
import { openClaudeCode } from './claudeCodeSession.js';
import type { CliDeps } from './cliDeps.js';

/**
 * VMD-9: a Claude Code session on this terminal that resolves and stages the conflicts; the
 * verified merge checks and commits them. Null without a terminal, where a conflict aborts.
 */
export function claudeCodeResolver(
  repoRoot: string,
  config: Config,
  deps: CliDeps,
): Resolver | null {
  if (!deps.interactive) return null;
  return {
    by: 'a Claude Code session',
    async resolve(conflict) {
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
      await session.start([conflictPrompt(conflict)], {
        cwd: conflict.cwd,
        fallback: `merge by hand (git merge ${conflict.branch}) and run ${conflict.again} again`,
      });
      return { kind: 'resolved' };
    },
  };
}
