import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { diffConfig, describeDiff, isEmptyDiff, type ConfigDiff } from '../config/configDiff.js';
import type { Config } from '../config/configSchema.js';
import {
  CONFIG_FILE,
  loadConfig,
  loadConfigIgnoringUnknownKeys,
  type LenientConfig,
} from '../config/loadConfig.js';
import type { Deviation, EventOf } from '../events/eventSchema.js';
import type { Git } from '../git/git.js';
import { SpecrunError } from '../errors.js';
import type { VerifyResult } from '../verify/verify.js';
import type { WorktreeConfigValidator } from './selfHosted.js';

export type WorktreeConfig =
  | { kind: 'unchanged'; ignoredKeys: string[] }
  | { kind: 'invalid'; problems: string[] }
  | { kind: 'changed'; config: Config; diff: ConfigDiff; ignoredKeys: string[] };

export type Propagation = EventOf<'config.committed'>['propagation'];

/**
 * SRD-41: the task's uncommitted edit of `specrun.config.json`, compared with the config in force.
 * A missing or unparsable file is the agent's to fix, like a red verify step. SRD-44: in a checkout
 * of specrun itself the worktree's build validates it, and keys this build doesn't know are ignored.
 */
export async function readWorktreeConfig(
  worktree: string,
  git: Git,
  settled: Config,
  validate: WorktreeConfigValidator = () => Promise.resolve({ kind: 'unavailable' }),
): Promise<WorktreeConfig> {
  if ((await git.changedFiles('HEAD', [CONFIG_FILE])).length === 0) {
    return { kind: 'unchanged', ignoredKeys: [] };
  }
  const verdict = await validate(worktree);
  if (verdict.kind === 'invalid') return { kind: 'invalid', problems: verdict.problems };
  let loaded: LenientConfig;
  try {
    loaded =
      verdict.kind === 'valid'
        ? loadConfigIgnoringUnknownKeys(worktree)
        : { config: loadConfig(worktree), ignoredKeys: [] };
  } catch (error) {
    if (!(error instanceof SpecrunError)) throw error;
    const problems = [error.summary, ...error.details];
    return {
      kind: 'invalid',
      problems:
        verdict.kind === 'valid'
          ? [
              'the worktree build accepts it, but the running specrun build cannot read it:',
              ...problems,
            ]
          : problems,
    };
  }
  const { config, ignoredKeys } = loaded;
  const diff = diffConfig(settled, config);
  // A formatting-only edit changes nothing the runner uses: it goes into the task commit.
  return isEmptyDiff(diff)
    ? { kind: 'unchanged', ignoredKeys }
    : { kind: 'changed', config, diff, ignoredKeys };
}

/** Keys the main checkout's build would reject: they reach it with the spec merge (SRD-44). */
export function unknownKeysPropagation(ignoredKeys: readonly string[]): Propagation | null {
  if (ignoredKeys.length === 0) return null;
  return {
    status: 'skipped',
    reason: `it sets keys this specrun build does not know (${ignoredKeys.join(', ')}); they reach the main checkout when the spec merges`,
  };
}

/** A red verify round without running any step: the agent gets the problems to fix. */
export async function invalidConfigResult(
  problems: readonly string[],
  logFile: string,
): Promise<VerifyResult> {
  const text = [`${CONFIG_FILE} in the worktree is not a valid config:`, ...problems].join('\n');
  await mkdir(dirname(logFile), { recursive: true });
  await writeFile(logFile, `${text}\n`);
  return {
    ok: false,
    durationMs: 0,
    steps: [{ name: 'config', ok: false, durationMs: 0 }],
    summary: `${text}\nFull log: ${logFile}`,
  };
}

/** Removed verify steps weaken the gate the task is checked by: worth a human look in review. */
export function configDeviation(diff: ConfigDiff): Deviation | null {
  if (diff.removedSteps.length === 0) return null;
  return {
    kind: 'scope',
    what: `removed verify step(s) from ${CONFIG_FILE}: ${diff.removedSteps.join(', ')}`,
    why: `recorded by specrun: the runner adopts config changes automatically (${describeDiff(diff).join('; ')})`,
  };
}

/**
 * Cherry-picks the config commit onto the branch checked out in the main checkout, which is where
 * the next `specrun` command reads the config from. Never touches a user's own edit of the file.
 */
export async function propagateConfig(main: Git, sha: string): Promise<Propagation> {
  const branch = await main.currentBranch();
  if (branch === null) return { status: 'skipped', reason: 'the main checkout is detached' };
  if (!(await main.isClean([CONFIG_FILE]))) {
    return {
      status: 'skipped',
      reason: `${CONFIG_FILE} has uncommitted changes in the main checkout`,
    };
  }
  const picked = await main.cherryPick(sha);
  if (!picked.ok) {
    const last = picked.error.split('\n').at(-1) ?? picked.error;
    return { status: 'skipped', reason: `cherry-pick onto ${branch} failed: ${last}` };
  }
  return { status: 'picked', branch, commit: picked.sha };
}
