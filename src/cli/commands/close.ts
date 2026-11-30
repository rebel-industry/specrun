import type { Command } from 'commander';
import { proposedAdrsWarning } from '../../adr/proposedAdrs.js';
import { closeAll } from '../../archive/closeAll.js';
import { closeSpec, type CloseStep, type MergeResult } from '../../archive/closeSpec.js';
import { unreviewedWarning, type Unreviewed } from '../../archive/remainingWork.js';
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
import type { CliDeps } from '../cliDeps.js';
import { conflictResolvers } from '../conflictSession.js';
import { stepDuration } from '../eventLines.js';
import { offerImprove } from '../offerImprove.js';
import { archiveLines } from './archive.js';

/** Seams for tests: git and the verify commands, the lock owner check and the Claude Code process. */
export interface CloseOverrides {
  run?: ProcessRunner;
  isAlive?: (pid: number) => boolean;
  launch?: InteractiveRunner;
}

export function progressLine(step: CloseStep): string {
  switch (step.step) {
    case 'merge': {
      const how = step.fastForward ? 'fast-forward' : 'merge commit';
      return `merging ${step.branch} into ${step.into}: ${step.commits} commit(s), ${how}`;
    }
    case 'resolve':
      return (
        `conflicts in ${step.conflicts.join(', ')} — starting Claude Code to resolve them ` +
        `(exit it when the merge is committed)`
      );
    case 'verify':
      return `verify after the merge: ${step.steps.join(' → ')} …`;
    case 'verify-step': {
      const { name, ok, durationMs } = step.finished;
      return `  ${name}: ${ok ? 'ok' : 'failed'} (${stepDuration(durationMs)})`;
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

/** Closes and prints the report; shared with the question at the end of `specrun run`. */
export async function runClose(
  target: CloseTarget,
  repoRoot: string,
  config: Config,
  deps: CliDeps,
  overrides: CloseOverrides = {},
): Promise<void> {
  const closeDeps = {
    repoRoot,
    config,
    run: overrides.run ?? runCommand,
    now: deps.now,
    isAlive: overrides.isAlive ?? isProcessAlive,
    onProgress: (step: CloseStep) => deps.stdout(`${progressLine(step)}\n`),
    ...conflictResolvers(repoRoot, config, deps, overrides.launch ?? runInteractive),
  };
  const into = target.into === undefined ? {} : { into: target.into };

  const report = async (): Promise<{ into: string; lines: string[]; archived: string[] }> => {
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
      ],
    };
  };
  const closed = await report();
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
        await runClose(
          {
            spec: name ?? null,
            force: flags.force === true,
            ...(flags.into === undefined ? {} : { into: flags.into }),
          },
          repoRoot,
          config,
          deps,
          overrides,
        );
      },
    );
}
