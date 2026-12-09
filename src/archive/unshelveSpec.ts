import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { parse } from 'yaml';
import { proposedAdrsOf, refuseProposedAdrs } from '../adr/proposedAdrs.js';
import type { Config } from '../config/configSchema.js';
import { formatIssues } from '../config/loadConfig.js';
import { SpecrunError } from '../errors.js';
import { completeEvent, EVENTS_FILE, parseEvents } from '../events/eventStore.js';
import { deriveState } from '../events/taskState.js';
import { createGit, type Git } from '../git/git.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { SPEC_FILE, specDir } from '../spec/loadSpec.js';
import { specProjects } from '../spec/specProjects.js';
import { SpecSchema } from '../spec/specSchema.js';
import { deviationId } from '../stats/aggregate.js';
import type { VerifyLock } from '../verify/verifyLock.js';
import { archiveSpec, type ArchiveDeps, type ArchiveResult } from './archiveSpec.js';
import type { Resolver } from '../merge/resolver.js';
import { targetBranch, verifiedMerge } from '../merge/verifiedMerge.js';
import {
  closeMergeInput,
  mergedOrCancelled,
  type CloseStep,
  type MergeResult,
} from './closeSpec.js';
import { archiveRoot, isShelved, readArchivedHistory } from './history.js';
import { refuseUnreviewed, type Unreviewed } from './remainingWork.js';

export interface UnshelveOptions {
  spec: string;
  /** Branch to revive the spec on and merge into; default the main checkout's current one. */
  into?: string;
  /** Merge and archive although tasks are unfinished or findings unreviewed. */
  force: boolean;
  /** False (`--no-merge`): only make the spec live again, for `specrun run`. */
  merge: boolean;
}

export type UnshelveStep =
  | { step: 'fetch'; remote: string; branch: string }
  | { step: 'revive'; spec: string; into: string }
  | CloseStep;

export interface UnshelveDeps extends ArchiveDeps {
  /** Before the slow steps, so a terminal shows what runs. */
  onProgress?: (step: UnshelveStep) => void;
  /** As for close: resolves a merge's conflicts; without it a conflict aborts the merge. */
  resolver?: Resolver;
  /** As for close: the merge verify takes turns with the other verifies on the machine. */
  verifyLock?: VerifyLock;
  /** CTD-13: as for close, aborts the wait for the verify lock. */
  signal?: AbortSignal;
}

/** How the local branch relates to the one the remote has. */
export type BranchSync =
  | { kind: 'local-only' }
  | { kind: 'up-to-date' }
  | { kind: 'created' }
  | { kind: 'fast-forwarded' }
  | { kind: 'local-ahead' }
  | { kind: 'unreachable'; error: string };

export interface UnshelveResult {
  branch: string;
  remote: string | null;
  sync: BranchSync;
  into: string;
  /** The commit that brought the spec folder back. */
  revived: string;
  /** Reviewed deviations and improvements of history.json, recorded in the branch's log again. */
  carriedReviewed: number;
  /** Null with `--no-merge`. */
  closed:
    | (MergeResult & {
        archive: ArchiveResult;
        deletedBranch: string | null;
        /** Still-proposed ADRs of the spec; only non-empty with `force` (IXD-14). */
        proposedAdrs: string[];
        /** Findings no review settled; only non-zero with `force`. */
        unreviewed: Unreviewed;
      })
    | null;
}

/** The local branch as fresh as the remote's; refuses when they have diverged. */
async function syncBranch(
  git: Git,
  remote: string | null,
  branch: string,
  deps: UnshelveDeps,
): Promise<BranchSync> {
  const local = await git.branchExists(branch);
  if (remote === null) {
    if (!local) {
      throw new SpecrunError('git-failed', `Branch ${branch} does not exist`, [
        'it was shelved with --no-push, so only this repository had it',
      ]);
    }
    return { kind: 'local-only' };
  }
  deps.onProgress?.({ step: 'fetch', remote, branch });
  const fetched = await git.fetchBranch(remote, branch);
  if (!fetched.ok) {
    if (local) return { kind: 'unreachable', error: fetched.error };
    throw new SpecrunError('git-failed', `Fetching ${branch} from ${remote} failed`, [
      ...fetched.error.split('\n').slice(-10),
      'the branch does not exist locally either',
    ]);
  }
  const ref = `refs/heads/${branch}`;
  if (!local) {
    await git.updateRef(ref, fetched.sha);
    return { kind: 'created' };
  }
  const sha = await git.resolve(ref);
  if (sha === fetched.sha) return { kind: 'up-to-date' };
  if (await git.isAncestor(sha, fetched.sha)) {
    await git.updateRef(ref, fetched.sha);
    return { kind: 'fast-forwarded' };
  }
  if (await git.isAncestor(fetched.sha, sha)) return { kind: 'local-ahead' };
  throw new SpecrunError('git-failed', `${branch} and ${remote}/${branch} have diverged`, [
    'merge or reset one of them by hand, then unshelve again',
  ]);
}

/**
 * The spec is restored from `branch`, so its ADRs are read from there: the ADR folder is copied
 * to a temporary directory, which `proposedAdrsOf` reads like a checkout.
 */
async function proposedAdrsOnBranch(
  git: Git,
  config: Config,
  branch: string,
  name: string,
): Promise<string[]> {
  const adrDir = config.adrDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const files = (await git.listFiles(branch)).filter((file) => file.startsWith(`${adrDir}/`));
  if (files.length === 0) return [];
  const temp = mkdtempSync(join(tmpdir(), 'specrun-adrs-'));
  try {
    for (const file of files) {
      const content = await git.showFile(branch, file);
      if (content === null) continue;
      mkdirSync(dirname(join(temp, file)), { recursive: true });
      writeFileSync(join(temp, file), content);
    }
    return proposedAdrsOf(temp, config, [name]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * MRD-7: the projects of the branch's own copy of the spec, whose checks verify the merge. A copy
 * that doesn't parse (an unshelve with --force) counts as every project.
 */
async function projectsOnBranch(
  git: Git,
  branch: string,
  relDir: string,
): Promise<string[] | null> {
  const yaml = await git.showFile(branch, `${relDir}/${SPEC_FILE}`);
  if (yaml === null) return null;
  try {
    const parsed = SpecSchema.safeParse(parse(yaml));
    return parsed.success ? specProjects(parsed.data) : null;
  } catch {
    return null;
  }
}

/** Tasks not done according to the branch's own copy of the spec and its log. */
async function unfinishedOnBranch(
  git: Git,
  branch: string,
  relDir: string,
  name: string,
): Promise<string[]> {
  const path = `${relDir}/${SPEC_FILE}`;
  const yaml = await git.showFile(branch, path);
  if (yaml === null) {
    throw new SpecrunError('spec-missing', `${branch} has no ${path}`, [
      'unshelve with --force to merge it anyway',
    ]);
  }
  let value: unknown;
  try {
    value = parse(yaml);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SpecrunError('spec-invalid', `${branch}:${path} is not valid YAML`, [message]);
  }
  const parsed = SpecSchema.safeParse(value);
  if (!parsed.success) {
    throw new SpecrunError('spec-invalid', `${branch}:${path} is invalid`, [
      ...formatIssues(parsed.error),
      'unshelve with --force to merge it anyway',
    ]);
  }
  const spec = { ...parsed.data, title: parsed.data.title ?? name };
  const logPath = `${relDir}/${EVENTS_FILE}`;
  const log = (await git.showFile(branch, logPath)) ?? '';
  const state = deriveState(spec, parseEvents(log, `${branch}:${logPath}`).events);
  return spec.tasks
    .map((task) => ({ id: task.id, status: state.tasks.get(task.id)?.status ?? 'todo' }))
    .filter((task) => task.status !== 'done')
    .map((task) => `${task.id} (${task.status})`);
}

/**
 * SRD-36: brings a shelved spec back — the branch from its remote when needed, the spec folder as
 * before the shelve, the review marks of history.json into the branch's log — then, unless
 * `merge` is false, merges and archives it like `specrun close`.
 */
export async function unshelveSpec(
  options: UnshelveOptions,
  deps: UnshelveDeps,
): Promise<UnshelveResult> {
  const { repoRoot, config } = deps;
  const name = options.spec;
  const git = createGit(repoRoot, deps.run);
  const archiveDir = join(archiveRoot(repoRoot, config), name);
  const relArchive = relative(repoRoot, archiveDir);
  const relDir = relative(repoRoot, specDir(repoRoot, config, name));

  const history = readArchivedHistory(repoRoot, config, name);
  if (!isShelved(history)) {
    throw new SpecrunError('spec-invalid', `Spec "${name}" is not shelved`, [
      existsSync(archiveDir)
        ? `${relArchive} is the archive of a merged spec`
        : `there is no ${relArchive}`,
    ]);
  }
  const { branch, remote, shelvedAt, reason } = history.outcome;
  const workspace = specWorkspace(deps, name);
  workspace.refuseWhileRunning('let it finish or stop it before unshelving');
  if (existsSync(specDir(repoRoot, config, name))) {
    throw new SpecrunError('spec-invalid', `${relDir} exists next to the shelved spec`, [
      'remove or rename it first',
    ]);
  }
  // Updating the branch ref under a checkout of it would leave that checkout behind.
  const checkedOut = (await git.worktreeList()).find((entry) => entry.branch === branch);
  if (checkedOut !== undefined) {
    throw new SpecrunError('worktree-exists', `${branch} is checked out in ${checkedOut.path}`, [
      'switch that checkout to another branch or remove the worktree first',
    ]);
  }
  if (workspace.kind === 'own') {
    throw new SpecrunError('worktree-exists', `${relative(repoRoot, workspace.path)} exists`, [
      'remove it first — the next specrun run creates the worktree again',
    ]);
  }
  if (!(await git.isClean())) {
    throw new SpecrunError('checkout-dirty', `The main checkout ${repoRoot} has changes`, [
      'commit or stash them before unshelving',
    ]);
  }

  const sync = await syncBranch(git, remote, branch, deps);
  if (options.merge && !options.force) {
    const open = await unfinishedOnBranch(git, branch, relDir, name);
    if (open.length > 0) {
      throw new SpecrunError('spec-invalid', `Spec "${name}" has unfinished tasks`, [
        ...open,
        'unshelve with --force to merge it anyway, or with --no-merge to finish it first',
      ]);
    }
  }
  // Reviews of a shelved spec mark history.json, so it knows better than the branch's log.
  const unreviewed = options.merge
    ? refuseUnreviewed(
        [
          {
            spec: name,
            deviations: history.deviations.filter((d) => !d.reviewed).length,
            improvements: history.improvements.filter((i) => !i.reviewed).length,
          },
        ],
        { force: options.force, otherwise: 'use --no-merge, or unshelve with --force' },
      )
    : { deviations: 0, improvements: 0 };
  const proposedAdrs = options.merge
    ? refuseProposedAdrs(
        [{ spec: name, ids: await proposedAdrsOnBranch(git, config, branch, name) }],
        options.force,
      )
    : [];
  const current = await git.currentBranch();
  const into = await targetBranch(options.into, current, branch, (b) => git.branchExists(b));
  if (!(await git.branchExists(into))) {
    throw new SpecrunError('git-failed', `Branch ${into} does not exist`);
  }

  // Before anything changes the checkout: a failure here leaves only the extra branch commit.
  const reviewed = history.deviations.filter((d) => d.reviewed);
  const reviewedImprovements = history.improvements.filter((i) => i.reviewed);
  if (reviewed.length > 0 || reviewedImprovements.length > 0) {
    const logPath = `${relDir}/${EVENTS_FILE}`;
    const log = (await git.showFile(branch, logPath)) ?? '';
    const runId = `unshelve-${randomUUID()}`;
    const events = [
      ...(reviewed.length === 0
        ? []
        : [
            completeEvent(
              {
                t: 'deviations.reviewed',
                deviations: reviewed.map((d) => ({ task: d.task, id: deviationId(d) })),
              },
              runId,
              deps.now(),
            ),
          ]),
      ...(reviewedImprovements.length === 0
        ? []
        : [
            completeEvent(
              { t: 'improvements.reviewed', improvements: reviewedImprovements.map((i) => i.id) },
              runId,
              deps.now(),
            ),
          ]),
    ];
    const separator = log === '' || log.endsWith('\n') ? '' : '\n';
    const appended = events.map((e) => `${JSON.stringify(e)}\n`).join('');
    await git.commitFileOnBranch(branch, logPath, `${log}${separator}${appended}`, {
      subject: `chore(specrun): ${name} ${reviewedSubject(reviewed.length, reviewedImprovements.length)}`,
      body: '',
      trailers: config.commitTrailers,
    });
  }

  if (into !== current) await git.switchBranch(into, 'HEAD');
  deps.onProgress?.({ step: 'revive', spec: name, into });
  // The folder as the main branch had it, so the merge brings the branch's changes without a
  // modify/delete conflict.
  const hadDir = await git.hasPath(history.commit, relDir);
  if (hadDir) await git.restorePaths(history.commit, [relDir]);
  rmSync(archiveDir, { recursive: true, force: true });
  const revived = await git.commitPaths(
    { subject: `docs(${name}): unshelve spec`, body: '', trailers: config.commitTrailers },
    [...(hadDir ? [relDir] : []), relArchive],
  );
  if (revived === null) throw new SpecrunError('git-failed', 'Nothing to commit after unshelving');

  const result = {
    branch,
    remote,
    sync,
    into,
    revived,
    carriedReviewed: reviewed.length + reviewedImprovements.length,
  };
  if (!options.merge) return { ...result, closed: null };

  const merged = mergedOrCancelled(
    await verifiedMerge(
      closeMergeInput(
        {
          branch,
          into,
          again: `specrun close ${name}`,
          logName: name,
          specs: [name],
          projects: await projectsOnBranch(git, branch, relDir),
        },
        deps,
      ),
      deps,
    ),
  );
  deps.onProgress?.({ step: 'archive', spec: name });
  const archive = await archiveSpec(
    { spec: name, force: options.force, shelved: { shelvedAt, reason } },
    deps,
  );
  let deletedBranch: string | null = null;
  // `-d` also wants it merged into its upstream, which lacks the review-marks commit.
  if ((await git.branchExists(branch)) && (await git.isAncestor(branch, 'HEAD'))) {
    await git.deleteBranch(branch, true);
    deletedBranch = branch;
  }
  return { ...result, closed: { ...merged, archive, deletedBranch, proposedAdrs, unreviewed } };
}

/** Names what the review-marks commit carries back. */
function reviewedSubject(deviations: number, improvements: number): string {
  if (improvements === 0) return 'reviewed deviations';
  if (deviations === 0) return 'reviewed improvements';
  return 'reviewed deviations and improvements';
}
