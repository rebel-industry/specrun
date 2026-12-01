import type { Command } from 'commander';
import { proposedAdrsWarning } from '../../adr/proposedAdrs.js';
import { closeAll, remainingBeforeCloseAll } from '../../archive/closeAll.js';
import {
  closeSpec,
  remainingBeforeClose,
  type CloseDeps,
  type CloseStep,
  type MergeResult,
} from '../../archive/closeSpec.js';
import {
  describeRemaining,
  isSettled,
  unreviewedWarning,
  type Unreviewed,
} from '../../archive/remainingWork.js';
import type { Config } from '../../config/configSchema.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { SpecrunError } from '../../errors.js';
import {
  runCommand,
  runInteractive,
  type InteractiveRunner,
  type ProcessRunner,
} from '../../process/run.js';
import { isProcessAlive } from '../../runner/lock.js';
import { withAbortOnSignal, type SignalSource } from '../abortOnSignal.js';
import { machineVerifyLock, type CliDeps } from '../cliDeps.js';
import { openTasks } from '../afterRun.js';
import { conflictResolvers } from '../conflictSession.js';
import { stepDuration } from '../eventLines.js';
import { offerImprove } from '../offerImprove.js';
import { createRunExecutor } from '../runExecutor.js';
import { settle } from '../settle.js';
import { archiveLines, LIVING_DOCS_HINT } from './archive.js';
import { runReview } from './review.js';

/** Seams for tests: git and the verify commands, the lock owner check and the Claude Code process. */
export interface CloseOverrides {
  run?: ProcessRunner;
  isAlive?: (pid: number) => boolean;
  launch?: InteractiveRunner;
  setExitCode?: (code: number) => void;
  /** Registers the SIGINT and SIGTERM handlers; returns the unregister function. */
  onSignal?: SignalSource;
  /** Runs the spec's open tasks; resolves to whether it ended without a failure. */
  runTasks?: (spec: string, options: { retryBlocked: boolean }) => Promise<boolean>;
}

export function progressLine(step: CloseStep): string {
  switch (step.step) {
    case 'merge':
      return `merging ${step.branch} into ${step.into}: ${step.commits} commit(s), merge commit`;
    case 'resolve':
      return (
        `conflicts in ${step.conflicts.join(', ')} — starting Claude Code to resolve them ` +
        `(exit it when the merge is committed)`
      );
    case 'verify':
      return `verify after the merge: ${step.steps.join(' → ')} …`;
    case 'verify-wait':
      return `verify waits for another specrun verify (pid ${step.pid}) …`;
    case 'verify-unlocked':
      return `warning: ${step.message}`;
    case 'verify-step': {
      const { name, ok, durationMs, rerun } = step.finished;
      const verdict = ok ? (rerun ? 'ok on rerun' : 'ok') : rerun ? 'failed twice' : 'failed';
      return `  ${name}: ${verdict} (${stepDuration(durationMs)})`;
    }
    case 'archive':
      return `archiving ${step.spec} …`;
  }
}

/** The merge part of a close report; shared with `specrun unshelve`. */
export function merged(result: MergeResult): string {
  if (result.merge === 'already') return `${result.branch} was already merged into ${result.into}`;
  const resolved =
    result.resolved.length === 0 ? '' : `, conflicts resolved in ${result.resolved.join(', ')}`;
  return (
    `merged ${result.branch} into ${result.into} ` +
    `(${result.merge}, ${result.commits} commit(s)${resolved})`
  );
}

/** One report line per spec tag of a merge, with the command that undoes the spec (TGD-8). */
export function tagLines(result: MergeResult): string[] {
  return result.tags.map(({ tag, movedFrom }) => {
    const undo = `undo the spec with: git revert -m 1 ${tag}`;
    return movedFrom === null
      ? `  tagged ${tag} — ${undo}`
      : `  moved tag ${tag} from ${movedFrom.slice(0, 7)} — ${undo}`;
  });
}

/** The warnings of a forced close, as report lines; shared with `specrun unshelve`. */
export function warningLines(forced: { proposedAdrs: string[]; unreviewed: Unreviewed }): string[] {
  return [unreviewedWarning(forced.unreviewed), proposedAdrsWarning(forced.proposedAdrs)].filter(
    (line) => line !== null,
  );
}

export interface CloseTarget {
  /** Null: `--all`, the shared branch of `run --all`. */
  spec: string | null;
  into?: string;
  force: boolean;
}

function closeDepsOf(
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  overrides: CloseOverrides,
  signal?: AbortSignal,
): CloseDeps {
  return {
    repoRoot,
    config,
    run: overrides.run ?? runCommand,
    now: deps.now,
    isAlive: overrides.isAlive ?? isProcessAlive,
    verifyLock: machineVerifyLock(deps),
    ...(signal === undefined ? {} : { signal }),
    onProgress: (step: CloseStep) => deps.stdout(`${progressLine(step)}\n`),
    ...conflictResolvers(repoRoot, config, deps, overrides.launch ?? runInteractive),
  };
}

/** A run as `specrun run <spec>` starts it, without an improve session. */
async function runSpecTasks(
  spec: string,
  options: { retryBlocked: boolean },
  repoRoot: string,
  deps: CliDeps,
): Promise<boolean> {
  // Loaded again: an earlier run of this close may have committed a config change (SRD-41).
  const config = loadConfig(repoRoot);
  const flags = { base: 'HEAD', ui: true, ...options };
  const executor = await createRunExecutor(spec, flags, repoRoot, config, deps);
  const ended = await executor.execute(false);
  return (await executor.callUser(ended)) && ended.code === 0;
}

/**
 * SRD-46: on a terminal, offers the runs and reviews still needed until nothing is left; false
 * when something is. Without a terminal the close itself refuses.
 */
async function settleBeforeClose(
  target: CloseTarget,
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  overrides: CloseOverrides,
): Promise<boolean> {
  if (target.force || !deps.interactive) return true;
  const closeDeps = closeDepsOf(repoRoot, config, deps, overrides);
  const works =
    target.spec === null
      ? await remainingBeforeCloseAll(closeDeps)
      : await remainingBeforeClose(target.spec, closeDeps);
  const left = works.filter((work) => !isSettled(work));
  if (left.length === 0) return true;
  for (const work of left) {
    deps.stdout(`${work.spec} is not ready to close: ${describeRemaining(work)}\n`);
  }

  const specs = works.map((work) => work.spec);
  const runTasks =
    overrides.runTasks ?? ((spec, options) => runSpecTasks(spec, options, repoRoot, deps));
  return settle(
    {
      repoRoot,
      config,
      specs,
      reviewQuestion: 'Run specrun review?',
      rerun: async (options) => {
        for (const spec of specs) {
          if (openTasks(repoRoot, config, [spec]) === 0) continue;
          if (!(await runTasks(spec, options))) return false;
        }
        return openTasks(repoRoot, config, specs) === 0;
      },
      review: () =>
        runReview(specs, {}, repoRoot, config, deps, {
          ...(overrides.run === undefined ? {} : { run: overrides.run }),
          ...(overrides.launch === undefined ? {} : { launch: overrides.launch }),
        }),
      run: closeDeps.run,
    },
    deps,
  );
}

/** Closes and prints the report; shared with the question at the end of `specrun run`. */
export async function runClose(
  target: CloseTarget,
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  overrides: CloseOverrides = {},
): Promise<void> {
  const into = target.into === undefined ? {} : { into: target.into };

  const report = async (
    closeDeps: CloseDeps,
  ): Promise<{ into: string; lines: string[]; archived: string[] }> => {
    if (target.spec === null) {
      const result = await closeAll({ force: target.force, ...into }, closeDeps);
      const worktree =
        result.removedWorktree === null ? '' : `worktree ${result.removedWorktree} and `;
      return {
        into: result.into,
        archived: result.archived.map(({ spec }) => spec),
        lines: [
          ...warningLines(result),
          `Closed ${result.archived.length} spec(s): ${merged(result)}`,
          ...result.archived.flatMap(({ spec, archive }) => archiveLines(spec, archive)),
          `  removed ${worktree}branch ${result.branch}`,
          ...tagLines(result),
          LIVING_DOCS_HINT,
        ],
      };
    }
    const result = await closeSpec({ spec: target.spec, force: target.force, ...into }, closeDeps);
    return {
      into: result.into,
      archived: [target.spec],
      lines: [
        ...warningLines(result),
        `Closed ${target.spec}: ${merged(result)}`,
        ...archiveLines(target.spec, result.archive),
        ...(result.deletedBranch === null ? [] : [`  deleted branch ${result.deletedBranch}`]),
        ...tagLines(result),
        LIVING_DOCS_HINT,
      ],
    };
  };
  const closed = await withAbortOnSignal(
    (signal) => report(closeDepsOf(repoRoot, config, deps, overrides, signal)),
    overrides.onSignal,
  );
  closed.lines.push(`Nothing was pushed — git push when ${closed.into} is ready.`);
  deps.stdout(`${closed.lines.join('\n')}\n`);
  await offerImprove({ repoRoot, config, archived: closed.archived }, deps, {
    ...(overrides.run === undefined ? {} : { run: overrides.run }),
    ...(overrides.launch === undefined ? {} : { launch: overrides.launch }),
  });
}

export function register(program: Command, deps: CliDeps, overrides: CloseOverrides = {}): void {
  program
    .command('close')
    .description('Merge a finished spec into the current branch and archive it')
    .argument('[spec]', 'spec folder name')
    .option('--all', 'close every spec of specrun run --all (its shared branch)')
    .option('--into <branch>', 'merge into this branch instead of the checked-out one')
    .option('--force', 'close although tasks are unfinished, findings unreviewed or ADRs proposed')
    .action(
      async (
        name: string | undefined,
        flags: { all?: boolean; into?: string; force?: boolean },
      ) => {
        if ((name === undefined) === (flags.all !== true)) {
          throw new SpecrunError('spec-missing', 'Name a spec, or use --all');
        }
        const repoRoot = findRepoRoot(deps.cwd);
        const config = loadConfig(repoRoot);
        const target: CloseTarget = {
          spec: name ?? null,
          force: flags.force === true,
          ...(flags.into === undefined ? {} : { into: flags.into }),
        };
        if (!(await settleBeforeClose(target, repoRoot, config, deps, overrides))) {
          (overrides.setExitCode ?? ((code) => void (process.exitCode = code)))(1);
          return;
        }
        // Loaded again: a run may have committed a config change (SRD-41).
        await runClose(target, repoRoot, loadConfig(repoRoot), deps, overrides);
      },
    );
}
