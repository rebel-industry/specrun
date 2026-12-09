import { existsSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { SpecrunError } from '../errors.js';
import type { ProcessRunner } from '../process/run.js';
import type { CommitMessageParts } from './commitMessage.js';

export interface DiffStat {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface WorktreeEntry {
  path: string;
  head: string;
  /** Short branch name; null when detached. */
  branch: string | null;
}

export interface Git {
  head(): Promise<string>;
  /** Commit sha of `ref`; throws when it names no commit. */
  resolve(ref: string): Promise<string>;
  /** Tracked and untracked changes; limited to `paths` when given. */
  isClean(paths?: readonly string[]): Promise<boolean>;
  branchExists(name: string): Promise<boolean>;
  /** Short name of the checked-out branch; null when detached. */
  currentBranch(): Promise<string | null>;
  /** `git switch`, creating the branch from `base` when it doesn't exist. */
  switchBranch(name: string, base: string): Promise<void>;
  /** Whether `ref` is reachable from `of` (merged into it). */
  isAncestor(ref: string, of: string): Promise<boolean>;
  addAll(): Promise<void>;
  /** Writes the index as a tree object and returns its full hash. */
  writeTree(): Promise<string>;
  commit(message: CommitMessageParts): Promise<string>;
  /** Commits only `paths` (other staged or unstaged changes stay); null when they're unchanged. */
  commitPaths(message: CommitMessageParts, paths: readonly string[]): Promise<string | null>;
  resetSoft(sha: string): Promise<void>;
  /** Unstages everything (the index back to HEAD); the working tree stays as it is. */
  resetIndex(): Promise<void>;
  resetHardClean(): Promise<void>;
  /** Moves the checked-out branch to `sha`, discarding changes. */
  resetHard(sha: string): Promise<void>;
  diffStat(from: string, to: string): Promise<DiffStat>;
  /** Working-tree changes against `from`, untracked files included; limited to `paths` when given. */
  changedFiles(from: string, paths?: readonly string[]): Promise<string[]>;
  parkChanges(ref: string, message: string): Promise<string | null>;
  updateRef(ref: string, sha: string): Promise<void>;
  /**
   * Applies the change of the parked commit `ref` (its parent → `ref`) onto the current HEAD with a
   * 3-way merge, unstaged; HEAD doesn't move. Needs a clean tree. On conflicts `abort` restores a
   * clean tree (`ok: false`), `keep` leaves the markers in place (`ok: true`).
   */
  restoreParked(
    ref: string,
    onConflict: 'abort' | 'keep',
  ): Promise<{ ok: boolean; conflicts: string[] }>;
  /** Deletes `ref`; no error when it doesn't exist. */
  deleteRef(ref: string): Promise<void>;
  refExists(ref: string): Promise<boolean>;
  worktreeList(): Promise<WorktreeEntry[]>;
  /** Fails when the worktree has changes; retries a folder that something keeps writing into. */
  removeWorktree(path: string): Promise<void>;
  /** Fails when the branch is not merged — `force` skips git's check (callers check themselves). */
  deleteBranch(name: string, force?: boolean): Promise<void>;
  /**
   * Merges `branch` into the checked-out one; on failure returns git's message and the conflicted
   * files. `abort` (default) puts the checkout back as it was; `keep` leaves a conflicted merge in
   * progress for someone to resolve (a failure without conflicts is always aborted).
   */
  merge(
    branch: string,
    mode: 'ff-only' | 'merge' | 'no-ff',
    onConflict?: 'abort' | 'keep',
  ): Promise<{ ok: true } | { ok: false; error: string; conflicts: string[]; kept: boolean }>;
  /** The commit the tag `name` points at (peeled); null when there is no such tag. */
  tagTarget(name: string): Promise<string | null>;
  /** Sets the lightweight tag `name` on `sha`, moving it when it exists (`git tag -f`). */
  setTag(name: string, sha: string): Promise<void>;
  /**
   * TGD-4: the oldest commit on HEAD's first-parent chain that contains `branch` — the merge commit
   * that brought it in, or its tip after a fast-forward; null when HEAD doesn't contain it.
   */
  mergePoint(branch: string): Promise<string | null>;
  /** Whether a merge is in progress (`MERGE_HEAD` exists). */
  mergeInProgress(): Promise<boolean>;
  /** `git merge --abort`; no error when no merge is in progress. */
  abortMerge(): Promise<void>;
  /** `git add -- <paths>`: stages only these paths. */
  addPaths(paths: readonly string[]): Promise<void>;
  /** Commits the merge in progress with the message git prepared (`git commit --no-edit`). */
  concludeMerge(): Promise<string>;
  /** Amends HEAD with what is staged, keeping its message (`git commit --amend --no-edit`). */
  amend(): Promise<string>;
  /**
   * `git cherry-pick -x` onto the checked-out branch; on failure aborts it (a conflict would leave
   * the checkout half-applied) and returns git's message.
   */
  cherryPick(sha: string): Promise<{ ok: true; sha: string } | { ok: false; error: string }>;
  /** Commits reachable from `to` but not from `from`. */
  countCommits(from: string, to: string): Promise<number>;
  /**
   * The oldest commit that added one of `paths` (also paths deleted since); null when none did,
   * `paths` is empty or git fails.
   */
  oldestCommitAdding(paths: readonly string[]): Promise<string | null>;
  remoteExists(name: string): Promise<boolean>;
  /** `git push -u`, never forced: a remote branch that moved elsewhere makes it fail. */
  push(remote: string, branch: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Fetches the remote's `branch` into `refs/remotes/<remote>/<branch>`; returns its sha. */
  fetchBranch(
    remote: string,
    branch: string,
  ): Promise<{ ok: true; sha: string } | { ok: false; error: string }>;
  /** Content of `path` (relative to the repo root) at `ref`; null when it isn't there. */
  showFile(ref: string, path: string): Promise<string | null>;
  hasPath(ref: string, path: string): Promise<boolean>;
  /** Every file path in the tree of `ref`. */
  listFiles(ref: string): Promise<string[]>;
  /** `git checkout <ref> -- <paths>`: the working tree and index get the paths as at `ref`. */
  restorePaths(ref: string, paths: readonly string[]): Promise<void>;
  /**
   * Commits `content` as `path` on top of `branch` without checking it out (the branch must not be
   * checked out anywhere, its working tree would fall behind); returns the new sha.
   */
  commitFileOnBranch(
    branch: string,
    path: string,
    content: string,
    message: CommitMessageParts,
  ): Promise<string>;
}

const MERGE_MODE_ARGS: Record<'ff-only' | 'merge' | 'no-ff', string[]> = {
  'ff-only': ['--ff-only'],
  merge: ['--no-edit'],
  'no-ff': ['--no-ff', '--no-edit'],
};

export function createGit(cwd: string, run: ProcessRunner): Git {
  const git = async (args: string[], input?: string): Promise<string> => {
    const result = await run('git', args, { cwd, ...(input !== undefined ? { input } : {}) });
    if (result.code !== 0) {
      throw new SpecrunError('git-failed', `git ${args.join(' ')} failed`, [
        result.stderr.trim() || `exit code ${result.code}`,
      ]);
    }
    return result.stdout;
  };

  const lines = (text: string): string[] => text.split('\n').filter((line) => line !== '');

  const api: Git = {
    async head() {
      return (await git(['rev-parse', 'HEAD'])).trim();
    },

    async resolve(ref) {
      return (await git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
    },

    async isClean(paths) {
      const pathArgs = paths === undefined ? [] : ['--', ...paths];
      return (await git(['status', '--porcelain', ...pathArgs])).trim() === '';
    },

    async currentBranch() {
      const result = await run('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd });
      return result.code === 0 ? result.stdout.trim() : null;
    },

    async switchBranch(name, base) {
      await git(
        (await api.branchExists(name))
          ? ['switch', '--quiet', name]
          : ['switch', '--quiet', '-c', name, base],
      );
    },

    async branchExists(name) {
      const result = await run('git', ['show-ref', '--verify', '--quiet', `refs/heads/${name}`], {
        cwd,
      });
      return result.code === 0;
    },

    async isAncestor(ref, of) {
      const result = await run('git', ['merge-base', '--is-ancestor', ref, of], { cwd });
      if (result.code > 1) {
        throw new SpecrunError('git-failed', `git merge-base --is-ancestor ${ref} ${of} failed`, [
          result.stderr.trim() || `exit code ${result.code}`,
        ]);
      }
      return result.code === 0;
    },

    async addAll() {
      await git(['add', '-A']);
    },

    async writeTree() {
      return (await git(['write-tree'])).trim();
    },

    async commit({ subject, body, trailers }) {
      const sections = [subject, body, trailers.join('\n')].filter((s) => s !== '');
      await git(['commit', '-q', '--allow-empty', '-F', '-'], `${sections.join('\n\n')}\n`);
      return api.head();
    },

    async commitPaths({ subject, body, trailers }, paths) {
      if ((await git(['status', '--porcelain', '--', ...paths])).trim() === '') return null;
      // `add` first: `commit -- <path>` rejects files git doesn't know yet.
      await git(['add', '--', ...paths]);
      const sections = [subject, body, trailers.join('\n')].filter((s) => s !== '');
      await git(['commit', '-q', '-F', '-', '--', ...paths], `${sections.join('\n\n')}\n`);
      return api.head();
    },

    async resetSoft(sha) {
      await git(['reset', '--soft', sha]);
    },

    async resetIndex() {
      await git(['reset', '-q']);
    },

    async resetHardClean() {
      await git(['reset', '--hard', '-q']);
      await git(['clean', '-fdq']);
    },

    async resetHard(sha) {
      await git(['reset', '--hard', '-q', sha]);
    },

    async diffStat(from, to) {
      const out = await git(['diff', '--numstat', from, to]);
      const stat: DiffStat = { filesChanged: 0, insertions: 0, deletions: 0 };
      for (const line of lines(out)) {
        const [added = '', removed = ''] = line.split('\t');
        stat.filesChanged += 1;
        // Binary files show `-`.
        stat.insertions += Number(added) || 0;
        stat.deletions += Number(removed) || 0;
      }
      return stat;
    },

    async changedFiles(from, paths) {
      const pathArgs = paths === undefined ? [] : ['--', ...paths];
      const tracked = lines(await git(['diff', '--name-only', from, ...pathArgs]));
      const untracked = lines(
        await git(['ls-files', '--others', '--exclude-standard', ...pathArgs]),
      );
      return [...new Set([...tracked, ...untracked])].sort();
    },

    async parkChanges(ref, message) {
      if (await api.isClean()) return null;
      const head = await api.head();
      await git(['add', '-A']);
      const tree = (await git(['write-tree'])).trim();
      const sha = (await git(['commit-tree', tree, '-p', head, '-F', '-'], `${message}\n`)).trim();
      await git(['update-ref', ref, sha]);
      await api.resetHardClean();
      return sha;
    },

    async updateRef(ref, sha) {
      await git(['update-ref', ref, sha]);
    },

    async restoreParked(ref, onConflict) {
      if (!(await api.isClean())) {
        throw new SpecrunError(
          'git-failed',
          `Cannot restore ${ref}: the working tree is not clean`,
        );
      }
      const result = await run('git', ['cherry-pick', '--no-commit', ref], { cwd });
      const conflicts = lines(await git(['diff', '--name-only', '--diff-filter=U'])).sort();
      if (result.code !== 0 && conflicts.length === 0) {
        await run('git', ['cherry-pick', '--quit'], { cwd });
        await api.resetHardClean();
        throw new SpecrunError('git-failed', `git cherry-pick --no-commit ${ref} failed`, [
          (result.stdout + result.stderr).trim() || `exit code ${result.code}`,
        ]);
      }
      // Drop the cherry-pick state so later commits work.
      await run('git', ['cherry-pick', '--quit'], { cwd });
      if (conflicts.length > 0 && onConflict === 'abort') {
        await api.resetHardClean();
        return { ok: false, conflicts };
      }
      await api.resetIndex();
      return { ok: true, conflicts };
    },

    async deleteRef(ref) {
      await git(['update-ref', '-d', ref]);
    },

    async refExists(ref) {
      const result = await run('git', ['show-ref', '--verify', '--quiet', ref], { cwd });
      return result.code === 0;
    },

    async worktreeList() {
      const out = await git(['worktree', 'list', '--porcelain']);
      const entries: WorktreeEntry[] = [];
      let current: WorktreeEntry | null = null;
      for (const line of out.split('\n')) {
        if (line.startsWith('worktree ')) {
          current = { path: line.slice('worktree '.length), head: '', branch: null };
          entries.push(current);
        } else if (current && line.startsWith('HEAD ')) {
          current.head = line.slice('HEAD '.length);
        } else if (current && line.startsWith('branch ')) {
          current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
        }
      }
      return entries;
    },

    async removeWorktree(path) {
      const result = await run('git', ['worktree', 'remove', path], { cwd });
      if (result.code === 0) return;
      const failed = new SpecrunError('git-failed', `git worktree remove ${path} failed`, [
        result.stderr.trim() || `exit code ${result.code}`,
      ]);
      // git unregisters a clean worktree even when deleting its folder fails — a daemon the verify
      // steps started there (the Nx daemon) still writes into it — and won't try again.
      const real = existsSync(path) ? realpathSync(path) : null;
      const registered = (await api.worktreeList()).some(
        (e) => existsSync(e.path) && realpathSync(e.path) === real,
      );
      if (real === null || registered) throw failed;
      try {
        await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        throw new SpecrunError('git-failed', `Could not delete the worktree folder ${path}`, [
          error instanceof Error ? error.message : String(error),
          'git no longer tracks it — stop what still runs there (e.g. `npx nx daemon --stop`) ' +
            'and delete the folder',
        ]);
      }
    },

    async deleteBranch(name, force = false) {
      await git(['branch', '-q', force ? '-D' : '-d', name]);
    },

    async merge(branch, mode, onConflict = 'abort') {
      const args = MERGE_MODE_ARGS[mode];
      const result = await run('git', ['merge', '-q', ...args, branch], { cwd });
      if (result.code === 0) return { ok: true };
      const error = (result.stdout + result.stderr).trim() || `exit code ${result.code}`;
      const conflicts = lines(await git(['diff', '--name-only', '--diff-filter=U'])).sort();
      const kept = onConflict === 'keep' && conflicts.length > 0;
      // A conflicted merge would leave the checkout half-merged; put it back unless asked to keep.
      if (!kept) await api.abortMerge();
      return { ok: false, error, conflicts, kept };
    },

    async tagTarget(name) {
      const result = await run(
        'git',
        ['rev-parse', '--verify', '--quiet', `refs/tags/${name}^{commit}`],
        { cwd },
      );
      return result.code === 0 ? result.stdout.trim() : null;
    },

    async setTag(name, sha) {
      await git(['tag', '-f', name, sha]);
    },

    async mergePoint(branch) {
      const tip = await api.resolve(branch);
      if (!(await api.isAncestor(tip, 'HEAD'))) return null;
      // The first-parent chain down to the tip (excluding what the tip's parents reach) and the
      // commits descending from the tip: the answer is the last of the chain's leading run of those.
      const chain = lines(await git(['rev-list', '--first-parent', 'HEAD', '--not', `${tip}^@`]));
      const containing = new Set(lines(await git(['rev-list', '--ancestry-path', `${tip}..HEAD`])));
      containing.add(tip);
      let point: string | null = null;
      for (const sha of chain) {
        if (!containing.has(sha)) break;
        point = sha;
      }
      return point;
    },

    async mergeInProgress() {
      const result = await run('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd });
      return result.code === 0;
    },

    async abortMerge() {
      if (await api.mergeInProgress()) await run('git', ['merge', '--abort'], { cwd });
    },

    async addPaths(paths) {
      await git(['add', '--', ...paths]);
    },

    async concludeMerge() {
      await git(['commit', '-q', '--no-edit']);
      return api.head();
    },

    async amend() {
      await git(['commit', '-q', '--amend', '--no-edit']);
      return api.head();
    },

    async cherryPick(sha) {
      const result = await run('git', ['cherry-pick', '-x', sha], { cwd });
      if (result.code === 0) return { ok: true, sha: await api.head() };
      // Fails when nothing was started (e.g. a dirty index refused it): nothing to undo then.
      await run('git', ['cherry-pick', '--abort'], { cwd });
      return {
        ok: false,
        error: (result.stdout + result.stderr).trim() || `exit code ${result.code}`,
      };
    },

    async countCommits(from, to) {
      return Number((await git(['rev-list', '--count', `${from}..${to}`])).trim());
    },

    async oldestCommitAdding(paths) {
      if (paths.length === 0) return null;
      const result = await run('git', ['log', '--diff-filter=A', '--format=%H', '--', ...paths], {
        cwd,
      });
      if (result.code !== 0) return null;
      return lines(result.stdout).at(-1) ?? null;
    },

    async remoteExists(name) {
      return lines(await git(['remote'])).includes(name);
    },

    async push(remote, branch) {
      const result = await run('git', ['push', '-q', '-u', remote, branch], { cwd });
      if (result.code === 0) return { ok: true };
      return { ok: false, error: result.stderr.trim() || `exit code ${result.code}` };
    },

    async fetchBranch(remote, branch) {
      const tracking = `refs/remotes/${remote}/${branch}`;
      const result = await run(
        'git',
        ['fetch', '-q', remote, `+refs/heads/${branch}:${tracking}`],
        { cwd },
      );
      if (result.code !== 0) {
        return { ok: false, error: result.stderr.trim() || `exit code ${result.code}` };
      }
      return { ok: true, sha: await api.resolve(tracking) };
    },

    async showFile(ref, path) {
      if (!(await api.hasPath(ref, path))) return null;
      return git(['show', `${ref}:${path}`]);
    },

    async hasPath(ref, path) {
      const result = await run('git', ['cat-file', '-e', `${ref}:${path}`], { cwd });
      return result.code === 0;
    },

    async listFiles(ref) {
      return (await git(['ls-tree', '-r', '-z', '--name-only', ref])).split('\0').filter(Boolean);
    },

    async restorePaths(ref, paths) {
      await git(['checkout', '-q', ref, '--', ...paths]);
    },

    async commitFileOnBranch(branch, path, content, { subject, body, trailers }) {
      const parent = await api.resolve(`refs/heads/${branch}`);
      const blob = (await git(['hash-object', '-w', '--stdin'], content)).trim();
      // Rebuilds the trees along `path` with mktree; an index would need GIT_INDEX_FILE.
      const replace = async (tree: string | null, segments: string[]): Promise<string> => {
        const [name = '', ...rest] = segments;
        const entries =
          tree === null ? [] : (await git(['ls-tree', '-z', tree])).split('\0').filter(Boolean);
        const old = entries.find((entry) => entry.split('\t')[1] === name);
        const kept = entries.filter((entry) => entry !== old);
        const oldTree = old?.split(/\s/)[1] === 'tree' ? (old.split(/\s/)[2] ?? null) : null;
        const entry =
          rest.length === 0
            ? `100644 blob ${blob}\t${name}`
            : `040000 tree ${await replace(oldTree, rest)}\t${name}`;
        return (await git(['mktree', '-z'], [...kept, entry].map((e) => `${e}\0`).join(''))).trim();
      };
      const tree = await replace(`${parent}^{tree}`, path.split('/'));
      const sections = [subject, body, trailers.join('\n')].filter((s) => s !== '');
      const sha = (
        await git(['commit-tree', tree, '-p', parent, '-F', '-'], `${sections.join('\n\n')}\n`)
      ).trim();
      await git(['update-ref', `refs/heads/${branch}`, sha, parent]);
      return sha;
    },
  };
  return api;
}
