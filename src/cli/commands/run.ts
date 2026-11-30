import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import type { Command } from 'commander';
import { CONFIG_FILE, loadConfig, findRepoRoot } from '../../config/loadConfig.js';
import { SpecrunError } from '../../errors.js';
import { runsShared } from '../../git/workspace.js';
import { keepAwake } from '../../limits/keepAwake.js';
import { systemClock } from '../../limits/clock.js';
import { createUsageStore } from '../../limits/usageStore.js';
import {
  chime,
  chimeUntilKey,
  CHIME_MAX_MS,
  inSilentWindow,
  type ChimeEnd,
  type ChimeOutcome,
} from '../../process/chime.js';
import { runCommand } from '../../process/run.js';
import {
  runSpec,
  type RunAccount,
  type RunResult,
  type RunSpecDeps,
  type RunSpecOptions,
} from '../../runner/runSpec.js';
import { probeUsage } from '../../session/probeUsage.js';
import { createImproveSdkSession, createSdkSession } from '../../session/sdkSession.js';
import type { RunReporter } from '../../runner/reporter.js';
import {
  planAll,
  runAll,
  type RunAllDeps,
  type RunAllOptions,
  type RunAllResult,
} from '../../runner/runAll.js';
import {
  improveRun,
  type ImproveRunDeps,
  type ImproveRunOptions,
  type ImproveRunResult,
} from '../../runner/improveRun.js';
import { runnableSpecLines, runnableSpecs } from '../../runner/runnableSpecs.js';
import { listSpecs } from '../../spec/loadSpec.js';
import { createInkReporter, type InkReporter } from '../../ui/createInkReporter.js';
import { afterRun, allDone, openTasks, type AfterRunInput } from '../afterRun.js';
import { planLines, summaryMarkdown, summaryRows } from '../allSummary.js';
import type { CliDeps } from '../cliDeps.js';
import { createLineReporter } from '../lineReporter.js';
import { createRunControls, type RunControls } from '../runControls.js';
import { table } from '../table.js';
import { waitForKey } from '../waitForKey.js';
import { runClose } from './close.js';
import { setupConfig } from './init.js';
import { accountsFor } from '../accountsFor.js';
import { runReview } from './review.js';

// Same relative path from src/cli/commands (tsx, vitest) and dist/cli/commands (build).
const { version } = createRequire(import.meta.url)('../../../package.json') as {
  version: string;
};

/** Seams for tests: the orchestration, the exit code and the signal source. */
export interface RunCommandOverrides {
  runSpec?: (options: RunSpecOptions, deps: RunSpecDeps) => Promise<RunResult>;
  runAll?: (options: RunAllOptions, deps: RunAllDeps) => Promise<RunAllResult>;
  /** The questions after a complete run on a terminal. */
  afterRun?: (input: AfterRunInput, deps: CliDeps) => Promise<void>;
  /** The improve session after a complete run (IMD-12). */
  improveRun?: (options: ImproveRunOptions, deps: ImproveRunDeps) => Promise<ImproveRunResult>;
  setExitCode?: (code: number) => void;
  /** Registers the SIGINT and SIGTERM handlers; returns the unregister function. */
  onSignal?: (handlers: SignalHandlers) => () => void;
  keepAwake?: boolean;
  /** The repeated sound at the end of a run on a terminal; resolves on the key that stops it. */
  chime?: (outcome: ChimeOutcome) => Promise<ChimeEnd>;
  /** Defaults to `process.stdout.isTTY`. */
  isTTY?: boolean;
  createInkReporter?: (controls: RunControls) => InkReporter;
}

export interface SignalHandlers {
  /** SIGINT: Ctrl+C without the dashboard (which reads keys itself), or `kill -INT`. */
  interrupt: () => void;
  /** SIGTERM: always aborts right away. */
  terminate: () => void;
}

interface RunFlags {
  all?: boolean;
  dryRun?: boolean;
  task?: string;
  retryBlocked?: boolean;
  base: string;
  model?: string;
  burn?: boolean;
  account?: string;
  /** `--chime` / `--no-chime`; unset → `chimeOnFinish` from the config. */
  chime?: boolean;
  /** `--improve` / `--no-improve`; unset → `improveAfterRun` from the config. */
  improve?: boolean;
  // commander turns `--no-ui` into `ui: false`.
  ui: boolean;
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

function processSignals({ interrupt, terminate }: SignalHandlers): () => void {
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  return () => {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  };
}

const CHIME_HEADLINES: Readonly<Record<ChimeOutcome, string>> = {
  success: 'specrun finished',
  failure: 'specrun needs you',
};

/** How a run ended, for the exit code and the sound that calls the user back. */
interface RunEnded {
  code: number;
  /** `task.blocked` events of this run: a run can end 0 with tasks left blocked. */
  blocked: number;
}

/** Counts `task.blocked` on the way to `reporter`; the runner reports no tally of its own. */
function countingBlocks(reporter: RunReporter): { reporter: RunReporter; blocked: () => number } {
  let blocked = 0;
  return {
    reporter: {
      plan: (plan) => reporter.plan(plan),
      phase: (phase) => reporter.phase(phase),
      event: (event) => {
        if (event.t === 'task.blocked') blocked += 1;
        reporter.event(event);
      },
      activity: (update) => reporter.activity(update),
      turn: (update) => reporter.turn(update),
      waiting: (update) => reporter.waiting(update),
      log: (level, message) => reporter.log(level, message),
    },
    blocked: () => blocked,
  };
}

function chimeOnTerminal(outcome: ChimeOutcome): Promise<ChimeEnd> {
  return chimeUntilKey(outcome, {
    play: (played) =>
      chime(played, {
        platform: process.platform,
        spawn,
        bell: () => void process.stdout.write('\u0007'),
      }),
    clock: systemClock,
    waitForKey: (signal) => waitForKey(signal),
  });
}

export function buildRunOptions(
  spec: string,
  flags: RunFlags,
  workspace: RunSpecOptions['workspace'],
): RunSpecOptions {
  return {
    spec,
    base: flags.base,
    retryBlocked: flags.retryBlocked === true,
    workspace,
    ...(flags.burn === true ? { burn: true } : {}),
    ...(flags.task === undefined ? {} : { taskFilter: flags.task }),
    ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
  };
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

/** Prints the table and keeps it in `.specrun/logs/all/` (SRD-31). */
function reportAll(result: RunAllResult, repoRoot: string, base: string, deps: CliDeps): void {
  const at = deps.now();
  const file = join(
    repoRoot,
    '.specrun',
    'logs',
    'all',
    `summary-${at.toISOString().replace(/[:.]/g, '-')}.md`,
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, summaryMarkdown(result, at, base));
  const merged =
    result.merged > 0 ? [`merged ${result.merged} commit(s) of ${base} into specrun/all`] : [];
  deps.stdout(
    `${[...merged, table(summaryRows(result.specs)), `summary: ${relative(repoRoot, file)}`].join('\n')}\n`,
  );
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
      // SRD-41: replaced when a task commits a config change, so a run started afterwards uses it.
      let config = loadConfig(repoRoot);
      const setExitCode = overrides.setExitCode ?? ((code) => void (process.exitCode = code));
      const allOptions = {
        base: flags.base,
        retryBlocked: flags.retryBlocked === true,
        ...(flags.burn === true ? { burn: true } : {}),
        ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
      };
      if (flags.dryRun === true) {
        const plan = await planAll(allOptions, { repoRoot, config, run: runCommand });
        deps.stdout(`${planLines(plan, flags.base).join('\n')}\n`);
        setExitCode(plan.conflicts.length > 0 ? 1 : 0);
        return;
      }
      // MAD-15: tokens are resolved once, before any work starts; a failure ends the command here.
      const accounts = await accountsFor(
        repoRoot,
        config,
        flags.account === undefined ? { kind: 'all' } : { kind: 'pinned', name: flags.account },
        deps,
      );
      const [firstAccount, ...otherAccounts] = accounts.map(({ env, ...account }): RunAccount => ({
        ...account,
        env,
        probe: () => probeUsage({ cwd: repoRoot, ...(env === null ? {} : { env }) }),
      }));
      if (firstAccount === undefined) throw new SpecrunError('account-unknown', 'no account');
      const isTTY = overrides.isTTY ?? process.stdout.isTTY === true;

      /** One run with its own controls and dashboard; the questions afterwards may start another. */
      const improveDefault = flags.improve ?? config.improveAfterRun;
      const execute = async (mayImprove: boolean): Promise<RunEnded> => {
        const controller = new AbortController();
        // Bound late: the dashboard needs the controls, the controls log through the reporter.
        let reporter: RunReporter | null = null;
        const controls = createRunControls({
          abort: () => controller.abort(),
          log: (message) => reporter?.log('warn', message),
          improve: mayImprove ? improveDefault : null,
        });
        const unregister = (overrides.onSignal ?? processSignals)({
          interrupt: () => controls.interrupt(),
          terminate: () => controller.abort(),
        });
        const awake =
          overrides.keepAwake === false
            ? { stop: (): void => undefined }
            : keepAwake({ pid: process.pid, platform: process.platform, spawn });
        const color = deps.env['NO_COLOR'] === undefined && isTTY;
        // SRD-2: the dashboard on a terminal; log lines for pipes, files and `--no-ui`.
        const ink =
          flags.ui && isTTY
            ? (
                overrides.createInkReporter ??
                ((c: RunControls) => createInkReporter({ stdout: process.stdout, controls: c }))
              )(controls)
            : null;
        const counted = countingBlocks(
          ink?.reporter ?? createLineReporter(deps.stdout, { color, now: deps.now }),
        );
        reporter = counted.reporter;
        try {
          const runDeps: RunSpecDeps = {
            repoRoot,
            config,
            session: createSdkSession(),
            run: runCommand,
            clock: systemClock,
            accounts: [firstAccount, ...otherAccounts],
            usageStore: createUsageStore({
              homedir: deps.homedir,
              now: deps.now,
              onWarning: (message) => reporter?.log('warn', message),
            }),
            reporter,
            signal: controller.signal,
            stop: controls.stop,
            version,
            onConfigChange: (changed) => {
              config = changed;
            },
          };
          const result =
            spec === undefined
              ? await (overrides.runAll ?? runAll)(allOptions, runDeps)
              : await (overrides.runSpec ?? runSpec)(
                  buildRunOptions(
                    spec,
                    flags,
                    runsShared(repoRoot, config, spec) ? 'shared' : 'own',
                  ),
                  runDeps,
                );
          let code = result.exitCode;
          if (controls.improve() === true) {
            const names = spec === undefined ? listSpecs(repoRoot, config) : [spec];
            const improved = await improveAfter(result.exitCode, names, runDeps, controls);
            if (improved === 'interrupted') code = 130;
          }
          await ink?.unmount();
          if ('specs' in result) reportAll(result, repoRoot, flags.base, deps);
          if (result.message !== undefined && result.exitCode !== 0) {
            deps.stderr(`specrun: ${result.message}\n`);
          }
          return { code, blocked: counted.blocked() };
        } catch (error) {
          if (controller.signal.aborted) throw error;
          // Printed here, not by main.ts, so the chime can call the user back to it.
          await ink?.unmount();
          deps.stderr(`specrun: ${error instanceof Error ? error.message : String(error)}\n`);
          return { code: 1, blocked: counted.blocked() };
        } finally {
          // Also on a throw, so main.ts prints its error below the last frame, not into it.
          await ink?.unmount();
          unregister();
          awake.stop();
        }
      };

      /** IMD-12: once, after a complete run; skipping or failing never changes the exit code. */
      const improveAfter = async (
        exitCode: number,
        names: readonly string[],
        runDeps: RunSpecDeps,
        controls: RunControls,
      ): Promise<'done' | 'interrupted'> => {
        const [first, ...rest] = names;
        if (exitCode !== 0 || first === undefined || runDeps.signal.aborted) return 'done';
        const log = (message: string): void => runDeps.reporter.log('warn', message);
        if (controls.stop.requested) {
          log('improve skipped — stop requested');
          return 'done';
        }
        const open = openTasks(repoRoot, config, names);
        if (open > 0) {
          log(`improve skipped — ${open} task(s) not done`);
          return 'done';
        }
        controls.lockImprove();
        try {
          const result = await (overrides.improveRun ?? improveRun)(
            {
              specs: [first, ...rest],
              ...(flags.burn === true ? { burn: true } : {}),
              ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
            },
            { ...runDeps, config, session: createImproveSdkSession() },
          );
          return result.kind === 'interrupted' ? 'interrupted' : 'done';
        } catch (error) {
          log(`improve failed: ${error instanceof Error ? error.message : String(error)}`);
          return 'done';
        }
      };

      /**
       * Calls whoever is away from the terminal until they press a key; false after Ctrl+C, which
       * also skips the questions.
       */
      const callUser = async ({ code, blocked }: RunEnded): Promise<boolean> => {
        const wanted = flags.chime ?? config.chimeOnFinish;
        // Ctrl+C (130): whoever ended the run is already at the terminal.
        if (!wanted || code === 130 || !isTTY || !deps.interactive) return true;
        // An explicit --chime asks for the sound now, so only the config default is kept quiet.
        const silenced =
          flags.chime !== true && inSilentWindow(deps.now(), config.chimeSilentBetween);
        if (silenced) return true;
        const outcome: ChimeOutcome = code === 0 && blocked === 0 ? 'success' : 'failure';
        deps.stdout(`♪ ${CHIME_HEADLINES[outcome]} — press any key to stop the chime\n`);
        const end = await (overrides.chime ?? chimeOnTerminal)(outcome);
        if (end === 'timeout') deps.stdout(`chime stopped after ${CHIME_MAX_MS / 60_000} min\n`);
        return end !== 'interrupt';
      };

      const ended = await execute(true);
      const { code } = ended;
      setExitCode(code);
      if (!(await callUser(ended))) return;
      // SRD-33: only after a complete run, and only where someone can answer.
      const specs = spec === undefined ? listSpecs(repoRoot, config) : [spec];
      const answerable = flags.ui && isTTY && deps.interactive;
      if (code !== 0 || !answerable || !allDone(repoRoot, config, specs)) return;
      const shared = spec === undefined || runsShared(repoRoot, config, spec);
      await (overrides.afterRun ?? afterRun)(
        {
          repoRoot,
          config,
          specs,
          rerun: async () => {
            const again = await execute(false);
            setExitCode(again.code);
            if (!(await callUser(again))) return false;
            return again.code === 0 && allDone(repoRoot, config, specs);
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
