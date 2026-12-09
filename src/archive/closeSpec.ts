import { join } from 'node:path';
import { SpecrunError } from '../errors.js';
import { refuseProposedAdrs } from '../adr/proposedAdrs.js';
import { createGit } from '../git/git.js';
import type { Resolver } from '../merge/resolver.js';
import {
  verifiedMerge,
  type MergeStep,
  type VerifiedMergeInput,
  type VerifiedMergeResult,
} from '../merge/verifiedMerge.js';
import { specWorkspace, SHARED_BRANCH } from '../workspace/specWorkspace.js';
import { loadSpec } from '../spec/loadSpec.js';
import { specProjects } from '../spec/specProjects.js';
import type { ProjectScope } from '../verify/verify.js';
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
   * Resolves the conflicts of a merge (e.g. a Claude Code session on this terminal); the merge
   * commits it. Without one a conflicting merge is aborted.
   */
  resolver?: Resolver;
  /** CTD-11: the merge verify takes turns with the other verifies on the machine. Default: none. */
  verifyLock?: VerifyLock;
  /** CTD-13: aborts the wait for the verify lock (Ctrl-C); a running verify step is not aborted. */
  signal?: AbortSignal;
}

export type CloseStep = MergeStep | { step: 'archive'; spec: string };

/** The merge part of a close: what the verified merge reports for a merge it made or found. */
export type MergeResult = Extract<VerifiedMergeResult, { kind: 'merged' }>;

export interface CloseResult extends MergeResult {
  archive: ArchiveResult;
  /** The spec branch, when close deleted it (archive only removes it with a worktree). */
  deletedBranch: string | null;
  /** Ids of ADRs of the spec that were still proposed; only non-empty with `force` (IXD-14). */
  proposedAdrs: string[];
  /** Findings no review settled; only non-zero with `force`. */
  unreviewed: Unreviewed;
}

/** What tells the merges of close, close --all and unshelve apart (VMD-7). */
export interface CloseMerge {
  /** The branch merged; also how messages name it. */
  branch: string;
  /** `--into`; default the main checkout's branch. */
  into: string | undefined;
  /** The command that resumes after a fix. */
  again: string;
  /** Folder of the verify log under `.specrun/logs`. */
  logName: string;
  /** TGD-3: the specs whose tag `spec/<spec>` goes on the merge point. */
  specs: readonly string[];
  /** MRD-7: whose checks verify the merged tree. */
  projects: ProjectScope;
}

/** VMD-7: the verified merge input of a close-like command; a red verify keeps the merge. */
export function closeMergeInput(merge: CloseMerge, deps: CloseDeps): VerifiedMergeInput {
  const { branch, again } = merge;
  const { signal, onProgress } = deps;
  return {
    cwd: deps.repoRoot,
    ref: branch,
    label: branch,
    target: { kind: 'pick', into: merge.into },
    mode: 'merge-commit',
    projects: merge.projects,
    onRed: {
      kind: 'keep',
      hint: `the merge is kept and nothing is archived — fix and commit, then run ${again} again`,
    },
    again,
    byHand: `merge it by hand (git merge ${branch}), then run ${again} again`,
    resolver: deps.resolver ?? null,
    verifyLock: deps.verifyLock,
    ...(signal === undefined ? {} : { signal }),
    tags: merge.specs,
    logFile: join(deps.repoRoot, '.specrun', 'logs', merge.logName, 'close-verify.log'),
    ...(onProgress === undefined ? {} : { onProgress }),
  };
}

/** A close goes on only after a merge; an ended one merged nothing and ends the close. */
export function mergedOrCancelled(result: VerifiedMergeResult): MergeResult {
  if (result.kind === 'merged') return result;
  if (result.how === 'interrupted') {
    throw new SpecrunError('cancelled', 'verify wait interrupted — nothing merged');
  }
  throw new SpecrunError('cancelled', `the merge ended (${result.how}) — nothing merged`);
}

/** Where a closable spec lives. */
interface ClosableSpec {
  branch: string;
  /** Root of the Spec workspace's live copy: the worktree while it exists (SRD-4), else the checkout. */
  base: string;
  worktree: string | null;
}

/** What no run or review can fix: a live run, the shared branch, a missing branch. */
async function locateClosable(name: string, deps: CloseDeps): Promise<ClosableSpec> {
  const { repoRoot, config } = deps;
  refuseShelved(repoRoot, config, name);
  const workspace = specWorkspace(deps, name);
  workspace.refuseWhileRunning('let it finish or stop it before closing');
  // SRD-32: its branch holds the other specs' work too.
  if (workspace.shared) {
    throw new SpecrunError('spec-invalid', `"${name}" runs on ${SHARED_BRANCH} with other specs`, [
      'close them together with specrun close --all',
    ]);
  }
  const { worktree, path: base } = workspace;
  const branch = workspace.branch();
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

  const merged = mergedOrCancelled(
    await verifiedMerge(
      closeMergeInput(
        {
          branch,
          into: options.into,
          again: `specrun close ${name}`,
          logName: name,
          specs: [name],
          projects: specProjects(loaded.spec),
        },
        deps,
      ),
      deps,
    ),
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
