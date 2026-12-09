import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { accountForSession } from './accountsFor.js';
import type { CliDeps } from './cliDeps.js';

export interface ClaudeCodeRequest {
  repoRoot: string;
  config: Config;
  /** Names the command in the terminal-required error, e.g. `specrun plan`. */
  command: string;
  /** What to do instead of a terminal, e.g. `use --print for the text`. */
  printHint: string;
  account: string | undefined;
}

export interface ClaudeCodeSession {
  start(
    args: readonly string[],
    options: { cwd: string; fallback: string },
  ): Promise<{ code: number }>;
}

/**
 * VMD-10: the one way specrun hands this terminal to Claude Code. Checks the terminal and
 * resolves the account up front (MAD-15), so a failure ends the command before the caller
 * writes anything; `start` then launches `claude` on that account.
 */
export async function openClaudeCode(
  request: ClaudeCodeRequest,
  deps: CliDeps,
): Promise<ClaudeCodeSession> {
  if (!deps.interactive) {
    throw new SpecrunError('terminal-required', `${request.command} needs a terminal`, [
      `run it in a terminal, or ${request.printHint}`,
    ]);
  }
  const account = await accountForSession(
    request.repoRoot,
    request.config,
    request.account,
    deps,
    deps.claudeCode.accounts,
  );
  return {
    async start(args, options) {
      const result = await deps.claudeCode.launch('claude', args, {
        cwd: options.cwd,
        env: account.env ?? deps.env,
      });
      if (result.error !== null) {
        throw new SpecrunError('claude-missing', 'Could not start claude', [
          result.error,
          `install Claude Code (https://claude.com/claude-code), or ${options.fallback}`,
        ]);
      }
      return { code: result.code };
    },
  };
}
