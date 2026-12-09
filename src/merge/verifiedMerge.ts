import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { createGit, type Git } from '../git/git.js';
import { PROTECTED_BRANCHES } from '../git/worktree.js';
import { resolveIndexConflict } from '../index/resolveIndexConflict.js';
import type { ProcessRunner } from '../process/run.js';
import type { Lock } from '../runner/lock.js';
import {
  finalVerifySteps,
  runVerify,
  type ProjectScope,
  type VerifyResult,
  type VerifyStepResult,
} from '../verify/verify.js';
import { holdVerifyLock, type VerifyLock } from '../verify/verifyLock.js';
import type { Resolver, ResolverOutcome } from './resolver.js';

/** What a verified merge reports before its slow steps; `branch` is the label of the merge. */
export type MergeStep =
  | { step: 'merge'; branch: string; into: string; commits: number }
  | { step: 'resolve'; branch: string; into: string; conflicts: string[] }
  | { step: 'verify'; steps: string[] }
  /** CTD-10: the merge verify waits for another specrun's verify (`pid`). */
  | { step: 'verify-wait'; pid: number }
  | { step: 'verify-unlocked'; message: string }
  | { step: 'verify-step'; finished: VerifyStepResult };

export type MergeTarget =
  /** The branch checked out in `cwd`; nothing is switched. */
  | { kind: 'current' }
  /** `into`, else the checked-out branch, else main / master; switched to when not checked out. */
  | { kind: 'pick'; into: string | undefined };

export interface VerifiedMergeInput {
  cwd: string;
  /** What git merges: a branch or a sha. */
  ref: string;
  /** How messages name what is merged. */
  label: string;
  target: MergeTarget;
  /** TGD-1: `merge-commit` always makes one; `fast-forward` does where it can. */
  mode: 'merge-commit' | 'fast-forward';
  /** MRD-7: whose checks verify the merged tree. */
  projects: ProjectScope;
  /** A red verify keeps the merge (`spec-invalid`) or undoes it (`git-failed`); `hint` ends the error. */
  onRed: { kind: 'keep' | 'undo'; hint: string };
  /** The command that resumes after a fix by hand. */
  again: string;
  /** The hint line of an aborted merge. */
  byHand: string;
  /** Without one a conflict that is not only the generated index aborts the merge. */
  resolver: Resolver | null;
  /** CTD-11: the merge verify takes turns with the other verifies on the machine. */
  verifyLock: VerifyLock | undefined;
  /** CTD-13: aborts the wait for the verify lock; a running verify step is not aborted. */
  signal?: AbortSignal;
  /** TGD-3: the specs whose tag `spec/<spec>` goes on the merge point. */
  tags: readonly string[];
  logFile: string;
  onProgress?: (step: MergeStep) => void;
}

export interface VerifiedMergeDeps {
  config: Config;
  run: ProcessRunner;
}

export interface SpecTag {
  /** `spec/<spec>`. */
  tag: string;
  commit: string;
  /** TGD-5: where an existing tag pointed before it was moved; null when new or already there. */
  movedFrom: string | null;
}

export type VerifiedMergeResult =
  | {
      kind: 'merged';
      /** The label of the merge. */
      branch: string;
      into: string;
      /** `already`: merged before (e.g. by hand), nothing to merge. */
      merge: 'already' | 'fast-forward' | 'merge-commit';
      commits: number;
      /** Files the resolver resolved; empty without one. */
      resolved: string[];
      /** TGD-2: null when the result's tree is one the ref already had, or nothing was merged. */
      verify: VerifyResult | null;
      /** TGD-3: the spec tags set on the merge point; `[]` with `tagOnClose: false`. */
      tags: SpecTag[];
    }
  /** Nothing merged: the wait for the lock was aborted, or the resolver ended the merge. */
  | { kind: 'ended'; how: 'interrupted' | 'stopped' | 'weekly' };

type Ended = Extract<VerifiedMergeResult, { kind: 'ended' }>;

/** A merge in progress and what its checks need. */
interface MergeContext {
  input: VerifiedMergeInput;
  config: Config;
  run: ProcessRunner;
  git: Git;
  into: string;
  /** HEAD before the merge: where an undo goes back to. */
  before: string;
  /** The commit `ref` names. */
  refCommit: string;
}

const MARKER = /^(<{7}|>{7})( |$)/m;

/** `--into`, else the main checkout's branch, else (checkout on the merged branch) main / master. */
export async function targetBranch(
  into: string | undefined,
  current: string | null,
  ref: string,
  branchExists: (name: string) => Promise<boolean>,
): Promise<string> {
  if (into !== undefined) return into;
  // `"worktree": false` leaves the checkout on the spec branch; the base is main / master then.
  if (current !== null && current !== ref) return current;
  for (const name of PROTECTED_BRANCHES) if (await branchExists(name)) return name;
  throw new SpecrunError('git-failed', `No branch to merge ${ref} into`, [
    'name one with --into <branch>',
  ]);
}

/**
 * The one way a branch is merged for close, close --all, unshelve and run --all: merges `ref`
 * into the target, has conflicts resolved, verifies a merged tree no one verified before (TGD-2)
 * and tags the merge point (TGD-3). Whatever fails before the verify leaves the target as it was.
 */
export async function verifiedMerge(
  input: VerifiedMergeInput,
  deps: VerifiedMergeDeps,
): Promise<VerifiedMergeResult> {
  const { config } = deps;
  const git = createGit(input.cwd, deps.run);
  const into = await checkOutTarget(input, git);
  const before = await git.head();
  const commits = await git.countCommits('HEAD', input.ref);
  if (commits === 0) {
    const tags = await tagMergePoint(git, config, input);
    return {
      kind: 'merged',
      branch: input.label,
      into,
      merge: 'already',
      commits,
      resolved: [],
      verify: null,
      tags,
    };
  }
  const tipTree = await git.isAncestor('HEAD', input.ref);
  let held: Lock | null = null;
  if (!tipTree) {
    // CTD-13: the wait comes before the merge, so an interrupt leaves the repo untouched.
    const acquired = await waitForVerifyLock(input);
    if (acquired === 'aborted') return { kind: 'ended', how: 'interrupted' };
    held = acquired;
  }
  try {
    const refCommit = await git.resolve(input.ref);
    const context: MergeContext = { input, config, run: deps.run, git, into, before, refCommit };
    input.onProgress?.({ step: 'merge', branch: input.label, into, commits });
    const fastForward = input.mode === 'fast-forward' && tipTree;
    const merged = await mergeAndResolve(context, fastForward);
    if (merged.kind === 'ended') return merged;

    let verify: VerifyResult | null = null;
    if (!tipTree) {
      // runVerify releases the lock it is handed; from here on it is no longer ours to release.
      const taken = held;
      held = null;
      verify = await verifyMerge(context, taken);
    }
    const tags = await tagMergePoint(git, config, input);
    return {
      kind: 'merged',
      branch: input.label,
      into,
      merge: fastForward ? 'fast-forward' : 'merge-commit',
      commits,
      resolved: merged.resolved,
      verify,
      tags,
    };
  } finally {
    held?.release();
  }
}

/** VMD-2: the branch merged into, checked out in `cwd`. */
async function checkOutTarget(input: VerifiedMergeInput, git: Git): Promise<string> {
  const current = await git.currentBranch();
  if (input.target.kind === 'current') return current ?? 'HEAD';
  const into = await targetBranch(input.target.into, current, input.ref, (b) =>
    git.branchExists(b),
  );
  if (into === input.ref) {
    throw new SpecrunError('git-failed', `Cannot merge ${input.ref} into itself`);
  }
  if (!(await git.branchExists(into))) {
    throw new SpecrunError('git-failed', `Branch ${into} does not exist`);
  }
  if (into !== current) await git.switchBranch(into, 'HEAD');
  return into;
}

async function waitForVerifyLock(input: VerifiedMergeInput): Promise<Lock | 'aborted'> {
  const { onProgress, signal } = input;
  try {
    return await holdVerifyLock(input.verifyLock, {
      ...(signal === undefined ? {} : { signal }),
      onWait: (pid) => onProgress?.({ step: 'verify-wait', pid }),
      onWarning: (message) => onProgress?.({ step: 'verify-unlocked', message }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return 'aborted';
    throw error;
  }
}

/** VMD-4: merges and settles the conflicts; on any end but `merged` the target is as before. */
async function mergeAndResolve(
  context: MergeContext,
  fastForward: boolean,
): Promise<{ kind: 'merged'; resolved: string[] } | Ended> {
  const { input, config, git, into } = context;
  const mode = input.mode === 'merge-commit' ? 'no-ff' : fastForward ? 'ff-only' : 'merge';
  // Kept even without a resolver: a conflict in the generated index alone needs none (IXD-12).
  const merged = await git.merge(input.ref, mode, 'keep');
  if (merged.ok) return { kind: 'merged', resolved: [] };
  if (!merged.kept) {
    throw new SpecrunError('git-failed', `Merging ${input.label} into ${into} failed (aborted)`, [
      ...merged.error.split('\n').slice(-10),
      input.byHand,
    ]);
  }
  const left = await resolveIndexConflict(input.cwd, config, git, merged.conflicts);
  if (left.length === 0) {
    if (await git.mergeInProgress()) await git.concludeMerge();
    return { kind: 'merged', resolved: [] };
  }
  if (input.resolver === null) {
    await undo(context);
    throw new SpecrunError('git-failed', `Merging ${input.label} into ${into} failed (aborted)`, [
      `conflicted: ${left.join(', ')}`,
      input.byHand,
    ]);
  }
  input.onProgress?.({ step: 'resolve', branch: input.label, into, conflicts: left });
  const ended = await resolveConflicts(context, input.resolver, left);
  return ended ?? { kind: 'merged', resolved: left };
}

/** VMD-5: hands the conflicts to the resolver, checks its work and commits the merge. */
async function resolveConflicts(
  context: MergeContext,
  resolver: Resolver,
  conflicts: string[],
): Promise<Ended | null> {
  const { input, config, into } = context;
  const checks = finalVerifySteps(config, input.projects).map((step) => step.command);
  let outcome: ResolverOutcome;
  try {
    outcome = await resolver.resolve({
      cwd: input.cwd,
      branch: input.label,
      into,
      conflicts: [...conflicts],
      again: input.again,
      checks,
    });
  } catch (error) {
    await undo(context);
    throw error;
  }
  if (outcome.kind === 'ended') {
    await undo(context);
    return { kind: 'ended', how: outcome.how };
  }
  const reason =
    outcome.kind === 'failed' ? outcome.reason : await settleResolved(context, resolver, conflicts);
  if (reason === null) return null;
  await undo(context);
  throw new SpecrunError(
    'git-failed',
    `The conflicts merging ${input.label} into ${into} were not resolved (aborted)`,
    [`conflicted: ${conflicts.join(', ')}`, reason, input.byHand],
  );
}

/** Commits a resolved merge; returns why it can't be accepted, null when it is committed. */
async function settleResolved(
  context: MergeContext,
  resolver: Resolver,
  conflicts: string[],
): Promise<string | null> {
  const { input, config, git, into } = context;
  const marked = conflicts.filter((file) => hasMarkers(join(input.cwd, file)));
  if (marked.length > 0) return `conflict markers left in ${marked.join(', ')}`;
  if (await git.mergeInProgress()) {
    await git.addAll();
    await git.commit({
      subject: `Merge ${input.label} into ${into}`,
      body: `Conflicts resolved by ${resolver.by}: ${conflicts.join(', ')}`,
      trailers: config.commitTrailers,
    });
    return null;
  }
  // Q2: a resolver that committed exactly this merge itself did the job.
  if (!(await isTheMerge(context))) return 'the merge is no longer in progress';
  if (!(await git.isClean())) {
    await git.addAll();
    await git.amend();
  }
  return null;
}

/** Whether HEAD is the merge commit of `ref` onto `before`. */
async function isTheMerge(context: MergeContext): Promise<boolean> {
  const { input, before, refCommit } = context;
  const result = await context.run('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], {
    cwd: input.cwd,
  });
  if (result.code !== 0) return false;
  const parents = result.stdout.trim().split(' ').slice(1);
  return parents.length === 2 && parents[0] === before && parents[1] === refCommit;
}

function hasMarkers(path: string): boolean {
  try {
    return MARKER.test(readFileSync(path, 'utf8'));
  } catch {
    // A conflict resolved by deleting the file leaves nothing to check.
    return false;
  }
}

/** Puts the target back where it was before the merge, clearing `MERGE_HEAD` and stray commits. */
async function undo(context: MergeContext): Promise<void> {
  await context.git.resetHard(context.before);
}

/** VMD-3/VMD-6: verifies the merged tree; a red verify keeps or undoes the merge and throws. */
async function verifyMerge(context: MergeContext, lock: Lock | null): Promise<VerifyResult> {
  const { input, config, into } = context;
  const steps = finalVerifySteps(config, input.projects);
  input.onProgress?.({ step: 'verify', steps: steps.map((step) => step.name) });
  const verify = await runVerify({
    steps,
    cwd: input.cwd,
    logFile: input.logFile,
    run: context.run,
    onStep: (finished) => input.onProgress?.({ step: 'verify-step', finished }),
    ...(lock === null ? {} : { lock: () => Promise.resolve(lock) }),
  });
  if (verify.ok) return verify;
  const summary = verify.summary.split('\n');
  if (input.onRed.kind === 'keep') {
    throw new SpecrunError(
      'spec-invalid',
      `Verify failed after merging ${input.label} into ${into}`,
      [...summary, input.onRed.hint],
    );
  }
  await undo(context);
  throw new SpecrunError(
    'git-failed',
    `Verify failed after merging ${input.label} into ${into} (merge undone)`,
    [...summary, input.onRed.hint],
  );
}

/** TGD-4/TGD-5: sets `spec/<spec>` on the merge point, moving a tag that points elsewhere. */
async function tagMergePoint(
  git: Git,
  config: Config,
  input: VerifiedMergeInput,
): Promise<SpecTag[]> {
  if (!config.tagOnClose || input.tags.length === 0) return [];
  const commit = await git.mergePoint(input.ref);
  if (commit === null) {
    throw new SpecrunError('git-failed', `${input.label} is not merged into HEAD — nothing to tag`);
  }
  const tags: SpecTag[] = [];
  for (const spec of input.tags) {
    const tag = `spec/${spec}`;
    const current = await git.tagTarget(tag);
    if (current !== commit) await git.setTag(tag, commit);
    tags.push({ tag, commit, movedFrom: current === commit ? null : current });
  }
  return tags;
}
