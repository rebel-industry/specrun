import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import { SpecrunError } from '../errors.js';
import { refuseProposedAdrs, uniqueIds } from '../adr/proposedAdrs.js';
import { createGit } from '../git/git.js';
import {
  ranShared,
  SHARED_BRANCH,
  SHARED_ID,
  sharedWorktreePath,
} from '../workspace/specWorkspace.js';
import { lockFile, readLockPid } from '../runner/lock.js';
import { listSpecs } from '../spec/loadSpec.js';
import { projectsOfSpecs } from '../spec/specProjects.js';
import { archiveSpec, type ArchiveResult } from './archiveSpec.js';
import {
  mergeInto,
  refuseDirty,
  refuseDirtyBeforeOffer,
  type CloseDeps,
  type MergeResult,
} from './closeSpec.js';
import {
  refuseUnreviewed,
  remainingWork,
  unfinishedCount,
  type RemainingWork,
  type Unreviewed,
} from './remainingWork.js';

export interface CloseAllOptions {
  /** Branch to merge into; default the main checkout's current one. */
  into?: string;
  /** Close although specs on the shared branch have unfinished tasks. */
  force: boolean;
}

export interface CloseAllResult extends MergeResult {
  /** Every spec that ran on the shared branch, alphabetically. */
  archived: { spec: string; archive: ArchiveResult }[];
  /** Relative to the repo root; null with `"worktree": false`. */
  removedWorktree: string | null;
  /** Ids of ADRs of the members still proposed; only non-empty with `force` (IXD-14). */
  proposedAdrs: string[];
  /** Findings no review settled; only non-zero with `force`. */
  unreviewed: Unreviewed;
}

/** What no run or review can fix, then the specs that ran on the shared branch. */
async function locateMembers(
  deps: CloseDeps,
): Promise<{ root: string; worktree: string | null; members: string[] }> {
  const { repoRoot, config } = deps;
  for (const name of [SHARED_ID, ...listSpecs(repoRoot, config)]) {
    const pid = readLockPid(lockFile(repoRoot, name));
    if (pid !== null && deps.isAlive(pid)) {
      throw new SpecrunError('locked', `A run holds the lock of "${name}" (pid ${pid})`, [
        'let it finish or stop it before closing',
      ]);
    }
  }
  if (!(await createGit(repoRoot, deps.run).branchExists(SHARED_BRANCH))) {
    throw new SpecrunError('git-failed', `Branch ${SHARED_BRANCH} does not exist`, [
      'nothing to close — specrun run --all creates it',
    ]);
  }

  const path = sharedWorktreePath(repoRoot);
  const worktree = existsSync(path) ? path : null;
  const root = worktree ?? repoRoot;
  const members = listSpecs(root, config).filter((name) => ranShared(root, config, name));
  if (members.length === 0) {
    throw new SpecrunError('spec-missing', `No spec ran on ${SHARED_BRANCH}`, [
      worktree === null
        ? `with "worktree": false, switch the checkout to ${SHARED_BRANCH} first`
        : 'nothing to close',
    ]);
  }
  return { root, worktree, members };
}

/** As `remainingBeforeClose`, for every spec that ran on the shared branch. */
export async function remainingBeforeCloseAll(deps: CloseDeps): Promise<RemainingWork[]> {
  const { root, worktree, members } = await locateMembers(deps);
  const works = members.map((name) => remainingWork(root, deps.config, name));
  await refuseDirtyBeforeOffer(worktree, works, deps);
  return works;
}

/**
 * SRD-32: merges the shared branch of `run --all` once, verifies a real merge, archives every spec
 * that ran on it, then removes the shared worktree and branch. All checks come before the merge.
 */
export async function closeAll(options: CloseAllOptions, deps: CloseDeps): Promise<CloseAllResult> {
  const { repoRoot, config } = deps;
  const git = createGit(repoRoot, deps.run);

  const { root, worktree, members } = await locateMembers(deps);
  const works = members.map((name) => remainingWork(root, config, name));
  if (!options.force && unfinishedCount(works) > 0) {
    throw new SpecrunError('spec-invalid', `Specs on ${SHARED_BRANCH} have unfinished tasks`, [
      ...works.flatMap((work) =>
        work.unfinished.map((task) => `${work.spec}: ${task.id} (${task.status})`),
      ),
      'finish them (specrun run --all), or close with --force',
    ]);
  }
  const unreviewed = refuseUnreviewed(works, {
    force: options.force,
    otherwise: 'or close with --force',
  });
  const found = works.map((work) => ({ spec: work.spec, ids: work.proposedAdrs }));
  const proposedAdrs = options.force ? uniqueIds(found) : refuseProposedAdrs(found, false);
  await refuseDirty(worktree, deps);

  const merged = await mergeInto(
    {
      branch: SHARED_BRANCH,
      into: options.into,
      again: 'specrun close --all',
      logName: 'all',
      specs: members,
    },
    projectsOfSpecs(root, config, members),
    deps,
  );

  const archived: CloseAllResult['archived'] = [];
  for (const spec of members) {
    deps.onProgress?.({ step: 'archive', spec });
    archived.push({ spec, archive: await archiveSpec({ spec, force: options.force }, deps) });
  }
  let removedWorktree: string | null = null;
  if (worktree !== null) {
    await git.removeWorktree(worktree);
    removedWorktree = relative(repoRoot, worktree);
  }
  if (await git.branchExists(SHARED_BRANCH)) await git.deleteBranch(SHARED_BRANCH);
  return { ...merged, archived, removedWorktree, proposedAdrs, unreviewed };
}
