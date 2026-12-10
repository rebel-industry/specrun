import type { Command } from 'commander';
import { readArchivedHistories } from '../../archive/history.js';
import type { Config } from '../../config/configSchema.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { SpecrunError } from '../../errors.js';
import { createGit } from '../../git/git.js';
import { improveMessage } from '../../improve/improveMessage.js';
import { lastMerged } from '../../improve/mergedSpecs.js';
import { runCommand, type ProcessRunner } from '../../process/run.js';
import { openClaudeCode } from '../claudeCodeSession.js';
import type { CliDeps } from '../cliDeps.js';
import { askYes } from '../prompter.js';
import { stamped } from '../stamped.js';

const DEFAULT_LAST = 10;
const SHORT_SHA_LENGTH = 7;

/** Seams for tests: git and the exit code. */
export interface ImproveOverrides {
  run?: ProcessRunner;
  setExitCode?: (code: number) => void;
}

export interface ImproveFlags {
  last?: string | number;
  print?: boolean;
  account?: string;
}

function parseLast(value: string | number | undefined, config: Config): number {
  if (value === undefined) return config.improveEvery ?? DEFAULT_LAST;
  const text = String(value);
  const parsed = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(parsed) || parsed < 1) {
    throw new SpecrunError('spec-invalid', `--last must be a positive integer, got "${text}"`, [
      'for example --last 5',
    ]);
  }
  return parsed;
}

/**
 * Starts an interactive improve session on the last merged specs; resolves to Claude's exit
 * code, or null after --print. Shared with the offer after a close.
 */
export async function runImprove(
  flags: ImproveFlags,
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  overrides: ImproveOverrides = {},
): Promise<number | null> {
  const last = parseLast(flags.last, config);
  const run = overrides.run ?? runCommand;
  const git = createGit(repoRoot, run);
  const specs = lastMerged(readArchivedHistories(repoRoot, config), last);
  const rangeStart = await git.oldestCommitAdding(
    specs.map((h) => `${config.specsDir}/${h.spec}/tasks.yaml`),
  );
  const message = improveMessage(specs, rangeStart);

  if (flags.print === true) {
    deps.stdout(`${message}\n`);
    return null;
  }
  const session = await openClaudeCode(
    {
      repoRoot,
      config,
      command: 'specrun improve',
      printHint: 'use --print for the message',
      account: flags.account,
    },
    deps,
  );

  const focus = specs.length > 0 ? ` — focus: last ${specs.length} merged specs` : '';
  deps.stdout(stamped(deps.now(), `Improving the architecture with Claude${focus}\n`));
  const cleanBefore = await git.isClean();
  const result = await session.start([message], { cwd: repoRoot, fallback: 'use --print' });

  // IMD-6: only what this session left behind is offered; earlier changes are the user's own.
  if (cleanBefore && !(await git.isClean())) {
    if (await askYes(deps, 'Commit the improve changes?')) {
      await git.addAll();
      const sha = await git.commit({
        subject: 'docs: improve session',
        body: '',
        trailers: config.commitTrailers,
      });
      deps.stdout(
        stamped(
          deps.now(),
          `✔ Committed docs: improve session (commit ${sha.slice(0, SHORT_SHA_LENGTH)})\n`,
        ),
      );
    } else {
      deps.stdout(
        stamped(
          deps.now(),
          'Uncommitted changes left — specrun close refuses until they are committed or stashed.\n',
        ),
      );
    }
  }
  return result.code;
}

export function register(program: Command, deps: CliDeps, overrides: ImproveOverrides = {}): void {
  program
    .command('improve')
    .description('Improve the architecture with Claude Code, focused on the last merged specs')
    .option('--last <n>', 'how many of the last merged specs to focus on (default: improveEvery)')
    .option('--print', 'print the message Claude would get instead of starting it')
    .option('--account <name>', 'start Claude on this account (default: the priority account)')
    .action(async (flags: ImproveFlags) => {
      const repoRoot = findRepoRoot(deps.cwd);
      const config = loadConfig(repoRoot);
      const code = await runImprove(flags, repoRoot, config, deps, overrides);
      if (code !== null) {
        (overrides.setExitCode ?? ((c) => void (process.exitCode = c)))(code);
      }
    });
}
