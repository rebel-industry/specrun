import { processSignals } from './abortOnSignal.js';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { systemClock } from '../limits/clock.js';
import { keepAwake } from '../limits/keepAwake.js';
import { createUsageStore } from '../limits/usageStore.js';
import {
  chime,
  chimeUntilKey,
  CHIME_MAX_MS,
  inSilentWindow,
  type ChimeEnd,
  type ChimeOutcome,
} from '../process/chime.js';
import { runCommand } from '../process/run.js';
import {
  improveRun,
  type ImproveRunDeps,
  type ImproveRunOptions,
  type ImproveRunResult,
} from '../runner/improveRun.js';
import type { RunReporter } from '../runner/reporter.js';
import {
  runAll,
  type RunAllDeps,
  type RunAllOptions,
  type RunAllResult,
} from '../runner/runAll.js';
import type { RunAccount } from '../runner/accountPool.js';
import {
  runSpec,
  type RunResult,
  type RunSpecDeps,
  type RunSpecOptions,
} from '../runner/runSpec.js';
import { probeUsage } from '../session/probeUsage.js';
import { createImproveSdkSession, createSdkSession } from '../session/sdkSession.js';
import {
  createSessionDriver,
  type SessionDriver,
  type SessionDriverDeps,
} from '../session/sessionDriver.js';
import { listSpecs } from '../spec/loadSpec.js';
import { createInkReporter, type InkReporter } from '../ui/createInkReporter.js';
import { accountsFor } from './accountsFor.js';
import { openTasks } from './afterRun.js';
import { summaryMarkdown, summaryRows } from './allSummary.js';
import { machineVerifyLock, type CliDeps } from './cliDeps.js';
import { createLineReporter } from './lineReporter.js';
import { createRunControls, type RunControls } from './runControls.js';
import { table } from './table.js';
import { waitForKey } from './waitForKey.js';

// Same relative path from src/cli (tsx, vitest) and dist/cli (build).
const { version } = createRequire(import.meta.url)('../../package.json') as {
  version: string;
};

/** Seams for tests: the orchestration and the signal source. */
export interface RunExecutorOverrides {
  runSpec?: (options: RunSpecOptions, deps: RunSpecDeps) => Promise<RunResult>;
  runAll?: (options: RunAllOptions, deps: RunAllDeps) => Promise<RunAllResult>;
  /** DSD-12: the run's session driver; sees the accounts, `burn` and sessions it gets. */
  createSessionDriver?: (deps: SessionDriverDeps) => SessionDriver;
  /** The improve session after a complete run (IMD-12). */
  improveRun?: (options: ImproveRunOptions, deps: ImproveRunDeps) => Promise<ImproveRunResult>;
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

export interface RunFlags {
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

type RunAccounts = readonly [RunAccount, ...RunAccount[]];

const CHIME_HEADLINES: Readonly<Record<ChimeOutcome, string>> = {
  success: 'specrun finished',
  failure: 'specrun needs you',
};

/** How a run ended, for the exit code and the sound that calls the user back. */
export interface RunEnded {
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

export function buildAllOptions(flags: RunFlags): RunAllOptions {
  return {
    base: flags.base,
    retryBlocked: flags.retryBlocked === true,
    ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
  };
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
    ...(flags.task === undefined ? {} : { taskFilter: flags.task }),
    ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
  };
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

export interface RunExecutor {
  /** One run with its own controls and dashboard; `flags` default to the executor's. */
  execute: (mayImprove: boolean, flags?: RunFlags) => Promise<RunEnded>;
  /**
   * Calls whoever is away from the terminal until they press a key; false after Ctrl+C, which
   * also skips the questions.
   */
  callUser: (ended: RunEnded) => Promise<boolean>;
  /** SRD-41: replaced when a task commits a config change. */
  config: () => Config;
}

/** Runs one spec, or every spec when `spec` is undefined; shared by `run` and `close`. */
export async function createRunExecutor(
  spec: string | undefined,
  flags: RunFlags,
  repoRoot: string,
  initialConfig: Config,
  deps: CliDeps,
  overrides: RunExecutorOverrides = {},
): Promise<RunExecutor> {
  let config = initialConfig;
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
  const execute = async (mayImprove: boolean, runFlags: RunFlags = flags): Promise<RunEnded> => {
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
      const runAccounts: RunAccounts = [firstAccount, ...otherAccounts];
      const sessions = { task: createSdkSession(), improve: createImproveSdkSession() };
      const usageStore = createUsageStore({
        homedir: deps.homedir,
        now: deps.now,
        onWarning: (message) => reporter?.log('warn', message),
      });
      const driver = (overrides.createSessionDriver ?? createSessionDriver)({
        repoRoot,
        accounts: runAccounts,
        burn: runFlags.burn === true,
        clock: systemClock,
        usageStore,
        reporter,
        stop: controls.stop,
        signal: controller.signal,
        sessions,
      });
      const runDeps: RunSpecDeps = {
        repoRoot,
        config,
        driver,
        singleAccount: runAccounts.length === 1,
        run: runCommand,
        clock: systemClock,
        verifyLock: machineVerifyLock(deps),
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
          ? await (overrides.runAll ?? runAll)(buildAllOptions(runFlags), {
              ...runDeps,
              merge: { session: sessions.task, account: firstAccount },
            })
          : await (overrides.runSpec ?? runSpec)(
              buildRunOptions(
                spec,
                runFlags,
                specWorkspace({ repoRoot, config }, spec).shared ? 'shared' : 'own',
              ),
              runDeps,
            );
      let code = result.exitCode;
      if (controls.improve() === true) {
        const names = spec === undefined ? listSpecs(repoRoot, config) : [spec];
        const improveDeps: ImproveRunDeps = {
          ...runDeps,
          // The config as the run left it: a task may have committed a change (SRD-41).
          config,
          session: sessions.improve,
          accounts: runAccounts,
          usageStore,
          ...(flags.burn === true ? { burn: true } : {}),
        };
        const improved = await improveAfter(result.exitCode, names, improveDeps, controls);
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
    improveDeps: ImproveRunDeps,
    controls: RunControls,
  ): Promise<'done' | 'interrupted'> => {
    const [first, ...rest] = names;
    if (exitCode !== 0 || first === undefined || improveDeps.signal.aborted) return 'done';
    const log = (message: string): void => improveDeps.reporter.log('warn', message);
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
          ...(flags.model === undefined ? {} : { modelOverride: flags.model }),
        },
        improveDeps,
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
    const silenced = flags.chime !== true && inSilentWindow(deps.now(), config.chimeSilentBetween);
    if (silenced) return true;
    const outcome: ChimeOutcome = code === 0 && blocked === 0 ? 'success' : 'failure';
    deps.stdout(`♪ ${CHIME_HEADLINES[outcome]} — press any key to stop the chime\n`);
    const end = await (overrides.chime ?? chimeOnTerminal)(outcome);
    if (end === 'timeout') deps.stdout(`chime stopped after ${CHIME_MAX_MS / 60_000} min\n`);
    return end !== 'interrupt';
  };

  return { execute, callUser, config: () => config };
}
