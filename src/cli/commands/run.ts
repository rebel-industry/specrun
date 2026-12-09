import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { CONFIG_FILE, loadConfig, findRepoRoot } from '../../config/loadConfig.js';
import { SpecrunError } from '../../errors.js';
import { specWorkspace } from '../../workspace/specWorkspace.js';
import { runCommand } from '../../process/run.js';
import { planAll } from '../../runner/runAll.js';
import { runnableSpecLines, runnableSpecs } from '../../runner/runnableSpecs.js';
import { listSpecs } from '../../spec/loadSpec.js';
import { afterRun, allDone, type AfterRunInput } from '../afterRun.js';
import { planLines } from '../allSummary.js';
import type { CliDeps } from '../cliDeps.js';
import {
  buildAllOptions,
  createRunExecutor,
  type RunExecutorOverrides,
  type RunFlags,
} from '../runExecutor.js';
import { runClose } from './close.js';
import { setupConfig } from './init.js';
import { runReview } from './review.js';

export type { SignalHandlers } from '../runExecutor.js';

/** Seams for tests: those of the run itself, the questions after it and the exit code. */
export interface RunCommandOverrides extends RunExecutorOverrides {
  /** The questions after a complete run on a terminal. */
  afterRun?: (input: AfterRunInput, deps: CliDeps) => Promise<void>;
  setExitCode?: (code: number) => void;
}

/** First run in a repo: offer the init wizard instead of failing on the missing config. */
async function ensureConfig(repoRoot: string, deps: CliDeps): Promise<void> {
  if (!deps.interactive || existsSync(join(repoRoot, CONFIG_FILE))) return;
  const prompter = deps.prompter();
  let yes: boolean;
  try {
    yes = await prompter.confirm(`No ${CONFIG_FILE} in ${repoRoot} — set it up now?`, true);
  } finally {
    prompter.close();
  }
  if (!yes) {
    throw new SpecrunError('config-missing', `${CONFIG_FILE} not found in ${repoRoot}`, [
      'run specrun init to create it',
    ]);
  }
  await setupConfig(repoRoot, deps, { interactive: true });
}

function checkFlags(spec: string | undefined, flags: RunFlags): void {
  if (spec !== undefined && flags.all === true) {
    throw new SpecrunError('spec-missing', 'Name a spec, or use --all');
  }
  if (spec === undefined && flags.task !== undefined) {
    throw new SpecrunError('spec-invalid', '--task needs a spec');
  }
  if (flags.all === true && flags.task !== undefined) {
    throw new SpecrunError('spec-invalid', '--task needs a spec, not --all');
  }
  if (flags.dryRun === true && flags.all !== true) {
    throw new SpecrunError('spec-invalid', '--dry-run works with --all only');
  }
}

export function register(
  program: Command,
  deps: CliDeps,
  overrides: RunCommandOverrides = {},
): void {
  program
    .command('run')
    .description('Run a spec — or every spec with --all — task by task until done or a limit')
    .argument('[spec]', 'spec folder name under specsDir')
    .option('--all', 'run every spec, alphabetically, in one shared worktree')
    .option('--dry-run', 'with --all: show what would run, change nothing')
    .option('--task <id>', 'run only this task')
    .option(
      '--retry-blocked',
      'retry tasks blocked by the agent, max-turns, protocol or errors (verify-blocked tasks re-verify on every run)',
    )
    .option('--base <ref>', 'ref the spec branch is created from', 'HEAD')
    .option('--model <alias>', 'model alias for every session')
    .option(
      '-b, --burn',
      'with several accounts: move on when the 5-hour window is low instead of waiting',
    )
    .option('--account <name>', 'use only this account (no switching)')
    .option('--chime', 'repeat a sound when the run ends until a key is pressed')
    .option('--no-chime', 'no sound when the run ends')
    .option('-i, --improve', 'after the last task, run an improve session on the finished specs')
    .option('--no-improve', 'no improve session after the run')
    .option('--no-ui', 'plain log lines instead of the dashboard')
    .action(async (spec: string | undefined, flags: RunFlags) => {
      checkFlags(spec, flags);
      const repoRoot = findRepoRoot(deps.cwd);
      if (spec === undefined && flags.all !== true) {
        // IMD-42: read-only; before accounts, config change checks and locks.
        const setExit = overrides.setExitCode ?? ((code) => void (process.exitCode = code));
        deps.stdout(runnableSpecLines(runnableSpecs(repoRoot, loadConfig(repoRoot))));
        setExit(0);
        return;
      }
      await ensureConfig(repoRoot, deps);
      const initialConfig = loadConfig(repoRoot);
      const setExitCode = overrides.setExitCode ?? ((code) => void (process.exitCode = code));
      if (flags.dryRun === true) {
        const plan = await planAll(buildAllOptions(flags), {
          repoRoot,
          config: initialConfig,
          run: runCommand,
        });
        deps.stdout(`${planLines(plan, flags.base).join('\n')}\n`);
        setExitCode(plan.conflicts.length > 0 ? 1 : 0);
        return;
      }
      const executor = await createRunExecutor(
        spec,
        flags,
        repoRoot,
        initialConfig,
        deps,
        overrides,
      );
      const { execute, callUser } = executor;
      const ended = await execute(true);
      const { code } = ended;
      setExitCode(code);
      if (!(await callUser(ended))) return;
      const config = executor.config();
      // SRD-33: only after a complete run, and only where someone can answer.
      const specs = spec === undefined ? listSpecs(repoRoot, config) : [spec];
      const isTTY = overrides.isTTY ?? process.stdout.isTTY === true;
      const answerable = flags.ui && isTTY && deps.interactive;
      if (code !== 0 || !answerable || !allDone(repoRoot, config, specs)) return;
      const shared = spec === undefined || specWorkspace({ repoRoot, config }, spec).shared;
      await (overrides.afterRun ?? afterRun)(
        {
          repoRoot,
          config,
          specs,
          rerun: async ({ retryBlocked }) => {
            // Without `--task`: the tasks a review added are other ones.
            const { task: _task, ...rerunFlags } = flags;
            const again = await execute(false, {
              ...rerunFlags,
              retryBlocked: retryBlocked || flags.retryBlocked === true,
            });
            setExitCode(again.code);
            if (!(await callUser(again))) return false;
            return again.code === 0 && allDone(repoRoot, executor.config(), specs);
          },
          review: () => runReview(specs, {}, repoRoot, config, deps),
          close: () =>
            runClose(
              { spec: shared ? null : (spec ?? null), force: false },
              repoRoot,
              config,
              deps,
            ),
          closeCommand: shared ? 'specrun close --all' : `specrun close ${spec ?? ''}`,
          run: runCommand,
        },
        deps,
      );
    });
}
