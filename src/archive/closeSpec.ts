import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SpecrunError } from '../errors.js';
import { refuseProposedAdrs } from '../adr/proposedAdrs.js';
import { createGit } from '../git/git.js';
import { runsShared, SHARED_BRANCH } from '../git/workspace.js';
import { PROTECTED_BRANCHES, worktreePath } from '../git/worktree.js';
import { resolveIndexConflict } from '../index/resolveIndexConflict.js';
import { lockFile, readLockPid } from '../runner/lock.js';
import { loadSpec } from '../spec/loadSpec.js';
import { specProjects } from '../spec/specProjects.js';
import {
  runVerify,
  finalVerifySteps,
  type ProjectScope,
  type VerifyResult,
  type VerifyStepResult,
} from '../verify/verify.js';
import type { Lock } from '../runner/lock.js';
import type { VerifyLock } from '../verify/verifyLock.js';
import { archiveSpec, type ArchiveDeps, type ArchiveResult } from './archiveSpec.js';
import { refuseShelved } from './history.js';
import {
  refuseUnreviewed,
  remainingWork,
  unfinishedCount,
  type RemainingWork,
  type Unreviewed,
} from './remainingWork.js';

export interface CloseOptions {
  spec: string;
  /** Branch to merge into; default the main checkout's current one. */
  into?: string;
  /** Passed to archive: close although tasks are unfinished or findings unreviewed. */
  force: boolean;
}

export interface CloseDeps extends ArchiveDeps {
  /** Before the slow steps, so a terminal shows what runs. */
  onProgress?: (step: CloseStep) => void;
  /**
   * Resolves a conflicted merge left in progress in `cwd` and commits it (e.g. a Claude Code
   * session on this terminal). Without it a conflicting merge is aborted.
   */
  resolveConflicts?: (conflict: MergeConflict) => Promise<void>;
  /** CTD-11: the merge verify takes turns with the other verifies on the machine. Default: none. */
  verifyLock?: VerifyLock;
  /** CTD-13: aborts the wait for the verify lock (Ctrl-C); a running verify step is not aborted. */
  signal?: AbortSignal;
}

export interface MergeConflict {
  branch: string;
  into: string;
  /** Files with conflict markers, relative to `cwd`. */
  conflicts: string[];
  cwd: string;
  /** The command that resumes the close after a fix by hand. */
  again: string;
  /** MRD-7: the projects of the merged spec(s); null for every project. */
  projects: readonly string[] | null;
}

export type CloseStep =
  | { step: 'merge'; branch: string; into: string; commits: number; fastForward: boolean }
  | { step: 'resolve'; branch: string; into: string; conflicts: string[] }
  | { step: 'verify'; steps: string[] }
  /** CTD-10: the merge verify waits for another specrun's verify (`pid`). */
  | { step: 'verify-wait'; pid: number }
  | { step: 'verify-unlocked'; message: string }
  | { step: 'verify-step'; finished: VerifyStepResult }
  | { step: 'archive'; spec: string };

export interface MergeResult {
  branch: string;
  into: string;
  /** `already`: the branch was merged before (e.g. by hand), nothing to merge. */
  merge: 'already' | 'fast-forward' | 'merge-commit';
  commits: number;
  /** Files whose conflicts `resolveConflicts` resolved; empty for a clean merge. */
  resolved: string[];
  /** Null after a fast-forward or no merge: the tree is the one the last task verified. */
  verify: VerifyResult | null;
}

export interface CloseResult extends MergeResult {
  archive: ArchiveResult;
  /** The spec branch, when close deleted it (archive only removes it with a worktree). */
  deletedBranch: string | null;
  /** Ids of ADRs of the spec that were still proposed; only non-empty with `force` (IXD-14). */
  proposedAdrs: string[];
  /** Findings no review settled; only non-zero with `force`. */
  unreviewed: Unreviewed;
}

/** `--into`, else the main checkout's branch, else (checkout on the spec branch) main / master. */
export async function targetBranch(
  into: string | undefined,
  current: string | null,
  branch: string,
  branchExists: (name: string) => Promise<boolean>,
): Promise<string> {
  if (into !== undefined) return into;
  // `"worktree": false` leaves the checkout on the spec branch; the base is main / master then.
  if (current !== null && current !== branch) return current;
  for (const name of PROTECTED_BRANCHES) if (await branchExists(name)) return name;
  throw new SpecrunError('git-failed', `No branch to merge ${branch} into`, [
    'name one with --into <branch>',
  ]);
}

/** Where a closable spec lives. */
interface ClosableSpec {
  branch: string;
  /** Root of the live copy: the worktree while it exists (SRD-4), else the checkout. */
  base: string;
  worktree: string | null;
}

/** What no run or review can fix: a live run, the shared branch, a missing branch. */
async function locateClosable(name: string, deps: CloseDeps): Promise<ClosableSpec> {
  const { repoRoot, config } = deps;
  refuseShelved(repoRoot, config, name);
  const pid = readLockPid(lockFile(repoRoot, name));
  if (pid !== null && deps.isAlive(pid)) {
    throw new SpecrunError('locked', `A run holds the lock of "${name}" (pid ${pid})`, [
      'let it finish or stop it before closing',
    ]);
  }
  // SRD-32: its branch holds the other specs' work too.
  if (runsShared(repoRoot, config, name)) {
    throw new SpecrunError('spec-invalid', `"${name}" runs on ${SHARED_BRANCH} with other specs`, [
      'close them together with specrun close --all',
    ]);
  }
  const path = worktreePath(repoRoot, name);
  const worktree = existsSync(path) ? path : null;
  const base = worktree ?? repoRoot;
  const branch = loadSpec(base, config, name).spec.branch ?? `specrun/${name}`;
  if (!(await createGit(repoRoot, deps.run).branchExists(branch))) {
    throw new SpecrunError('git-failed', `Branch ${branch} does not exist`, [
      'nothing to merge — use specrun archive if the spec is already merged',
    ]);
  }
  return { branch, base, worktree };
}

async function refuseDirtyWorktree(worktree: string, deps: CloseDeps): Promise<void> {
  if (await createGit(worktree, deps.run).isClean()) return;
  throw new SpecrunError('git-failed', `Worktree ${worktree} has uncommitted changes`, [
    'commit or discard them first — only committed work is merged',
  ]);
}

async function refuseDirtyCheckout(deps: CloseDeps): Promise<void> {
  if (await createGit(deps.repoRoot, deps.run).isClean()) return;
  throw new SpecrunError('checkout-dirty', `The main checkout ${deps.repoRoot} has changes`, [
    'commit or stash them before merging',
  ]);
}

/** Only committed work is merged; shared with `close --all`. */
export async function refuseDirty(worktree: string | null, deps: CloseDeps): Promise<void> {
  if (worktree !== null) await refuseDirtyWorktree(worktree, deps);
  await refuseDirtyCheckout(deps);
}

/**
 * The dirty checks before a run or review is offered. A workspace with unfinished tasks may hold
 * an interrupted task's work, which the offered run continues; everything else must be clean.
 */
export async function refuseDirtyBeforeOffer(
  worktree: string | null,
  works: readonly RemainingWork[],
  deps: CloseDeps,
): Promise<void> {
  if (unfinishedCount(works) === 0) return refuseDirty(worktree, deps);
  if (worktree !== null) await refuseDirtyCheckout(deps);
}

/** Throws what no run or review can fix; returns what is left to do before the close. */
export async function remainingBeforeClose(
  name: string,
  deps: CloseDeps,
): Promise<RemainingWork[]> {
  const { base, worktree } = await locateClosable(name, deps);
  const works = [remainingWork(base, deps.config, name)];
  await refuseDirtyBeforeOffer(worktree, works, deps);
  return works;
}

/** Merges the spec branch into the main checkout's branch, verifies a real merge, archives. */
export async function closeSpec(options: CloseOptions, deps: CloseDeps): Promise<CloseResult> {
  const { repoRoot, config } = deps;
  const name = options.spec;
  const git = createGit(repoRoot, deps.run);

  const { branch, base, worktree } = await locateClosable(name, deps);
  const loaded = loadSpec(base, config, name);
  // Checked before merging, so a refusal leaves nothing half done.
  const work = remainingWork(base, config, name);
  if (!options.force && work.unfinished.length > 0) {
    throw new SpecrunError('spec-invalid', `Spec "${name}" has unfinished tasks`, [
      ...work.unfinished.map((task) => `${task.id} (${task.status})`),
      'finish them (specrun run), or close with --force',
    ]);
  }
  const unreviewed = refuseUnreviewed([work], {
    force: options.force,
    otherwise: 'or close with --force',
  });
  const proposedAdrs = refuseProposedAdrs([{ spec: name, ids: work.proposedAdrs }], options.force);
  await refuseDirty(worktree, deps);

  const merged = await mergeInto(
    { branch, into: options.into, again: `specrun close ${name}`, logName: name },
    specProjects(loaded.spec),
    deps,
  );

  deps.onProgress?.({ step: 'archive', spec: name });
  const archive = await archiveSpec({ spec: name, force: options.force }, deps);
  let deletedBranch: string | null = null;
  if (archive.removed === null && (await git.branchExists(branch))) {
    // Merged just now; `-d` would also want a pushed branch (shelve) in its upstream.
    await git.deleteBranch(branch, true);
    deletedBranch = branch;
  }
  return { ...merged, archive, deletedBranch, proposedAdrs, unreviewed };
}

export interface MergeTarget {
  branch: string;
  /** Branch to merge into; default the main checkout's current one. */
  into: string | undefined;
  /** The command that resumes after a fix. */
  again: string;
  logName: string;
}

/**
 * Merges `branch` into the target (`into`, else the main checkout's branch) and verifies a real
 * merge with the checks of `projects` (MRD-7); red keeps the merge and throws.
 */
export async function mergeInto(
  target: MergeTarget,
  projects: ProjectScope,
  deps: CloseDeps,
): Promise<MergeResult> {
  const { branch, into: intoOption, again, logName } = target;
  const { repoRoot, config } = deps;
  const git = createGit(repoRoot, deps.run);
  const current = await git.currentBranch();
  const into = await targetBranch(intoOption, current, branch, (b) => git.branchExists(b));
  if (into === branch) {
    throw new SpecrunError('git-failed', `Cannot merge ${branch} into itself`);
  }
  if (!(await git.branchExists(into))) {
    throw new SpecrunError('git-failed', `Branch ${into} does not exist`);
  }
  if (into !== current) await git.switchBranch(into, 'HEAD');

  let merge: CloseResult['merge'] = 'already';
  const commits = await git.countCommits('HEAD', branch);
  let verify: VerifyResult | null = null;
  let resolved: string[] = [];
  let held: Lock | null = null;
  try {
    if (commits > 0) {
      const fastForward = await git.isAncestor('HEAD', branch);
      // CTD-13: the wait comes before the merge, so an interrupt leaves the repo untouched.
      held = fastForward ? null : await acquireMergeVerifyLock(deps);
      deps.onProgress?.({ step: 'merge', branch, into, commits, fastForward });
      // Kept even without a resolver: a conflict in the generated index alone needs none (IXD-12).
      const merged = await git.merge(branch, fastForward ? 'ff-only' : 'merge', 'keep');
      const byHand = `merge it by hand (git merge ${branch}), then run ${again} again`;
      if (!merged.ok && !merged.kept) {
        throw new SpecrunError('git-failed', `Merging ${branch} into ${into} failed (aborted)`, [
          ...merged.error.split('\n').slice(-10),
          byHand,
        ]);
      }
      if (!merged.ok) {
        const left = await resolveIndexConflict(repoRoot, config, git, merged.conflicts);
        if (left.length > 0 && deps.resolveConflicts === undefined) {
          await git.abortMerge();
          throw new SpecrunError('git-failed', `Merging ${branch} into ${into} failed (aborted)`, [
            `conflicted: ${left.join(', ')}`,
            byHand,
          ]);
        }
        if (left.length > 0 && deps.resolveConflicts !== undefined) {
          const conflict = { branch, into, conflicts: left, cwd: repoRoot, again, projects };
          deps.onProgress?.({ step: 'resolve', branch, into, conflicts: left });
          await resolveMerge(conflict, deps.resolveConflicts, deps);
          resolved = left;
        }
      }
      merge = fastForward ? 'fast-forward' : 'merge-commit';

      // Only a real merge makes a tree no task verified.
      if (!fastForward) {
        const steps = finalVerifySteps(config, projects);
        const takenLock = held;
        held = null;
        deps.onProgress?.({ step: 'verify', steps: steps.map((step) => step.name) });
        verify = await runVerify({
          steps,
          cwd: repoRoot,
          logFile: join(repoRoot, '.specrun', 'logs', logName, 'close-verify.log'),
          run: deps.run,
          onStep: (finished) => deps.onProgress?.({ step: 'verify-step', finished }),
          ...(takenLock === null ? {} : { lock: () => Promise.resolve(takenLock) }),
        });
        if (!verify.ok) {
          throw new SpecrunError(
            'spec-invalid',
            `Verify failed after merging ${branch} into ${into}`,
            [
              ...verify.summary.split('\n'),
              `the merge is kept and nothing is archived — fix and commit, then run ${again} again`,
            ],
          );
        }
      }
    }

    return { branch, into, merge, commits, resolved, verify };
  } finally {
    // Only set when the merge or the conflict resolution ended before the verify took it over.
    held?.release();
  }
}

/** Waits for the machine's verify lock; an abort ends the close before anything is merged. */
async function acquireMergeVerifyLock(deps: CloseDeps): Promise<Lock | null> {
  const { verifyLock, signal, onProgress } = deps;
  if (verifyLock === undefined) return null;
  try {
    return await verifyLock.acquire({
      ...(signal === undefined ? {} : { signal }),
      onWait: (pid) => onProgress?.({ step: 'verify-wait', pid }),
      onWarning: (message) => onProgress?.({ step: 'verify-unlocked', message }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new SpecrunError('cancelled', 'verify wait interrupted — nothing merged');
    }
    throw error;
  }
}

/**
 * Hands the conflicted merge to `resolve`, then checks it ended in a commit of the branch on a
 * clean tree. A merge left unresolved is aborted, so the checkout is as it was before the close.
 */
async function resolveMerge(
  conflict: MergeConflict,
  resolve: (conflict: MergeConflict) => Promise<void>,
  deps: CloseDeps,
): Promise<void> {
  const { branch, into, again } = conflict;
  const git = createGit(conflict.cwd, deps.run);
  const byHand = `merge it by hand (git merge ${branch}), then run ${again} again`;
  try {
    await resolve(conflict);
  } catch (error) {
    await git.abortMerge();
    throw error;
  }
  if ((await git.mergeInProgress()) || !(await git.isAncestor(branch, 'HEAD'))) {
    await git.abortMerge();
    throw new SpecrunError(
      'git-failed',
      `The conflicts merging ${branch} into ${into} were not resolved (aborted)`,
      [`conflicted: ${conflict.conflicts.join(', ')}`, byHand],
    );
  }
  if (!(await git.isClean())) {
    throw new SpecrunError(
      'checkout-dirty',
      `The merge of ${branch} into ${into} is committed, but the checkout has changes`,
      [
        'the merge is kept and nothing is archived — commit or discard them, then run ' +
          `${again} again (it re-runs no verify for an existing merge: run the checks yourself)`,
      ],
    );
  }
}
