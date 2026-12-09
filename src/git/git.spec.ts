import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCommand } from '../process/run.js';
import { createGit, type Git } from './git.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const sh = (dir: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });

let dir: string;
let git: Git;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  sh(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  git = createGit(dir, (cmd, args, opts) => runCommand(cmd, args, { ...opts, env }));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('createGit', () => {
  it('commits with trailers and returns the new sha', async () => {
    writeFileSync(join(dir, 'b.txt'), 'two\n');
    await git.addAll();
    const sha = await git.commit({
      subject: 'feat: b (SR-3)',
      body: 'Added b.',
      trailers: ['Specrun-Task: SR-3', 'Specrun-Session: s1'],
    });
    expect(sha).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
    expect(sh(dir, 'log', '-1', '--format=%B')).toBe(
      'feat: b (SR-3)\n\nAdded b.\n\nSpecrun-Task: SR-3\nSpecrun-Session: s1\n\n',
    );
    expect(await git.head()).toBe(sha);
  });

  it('reports cleanliness', async () => {
    expect(await git.isClean()).toBe(true);
    writeFileSync(join(dir, 'c.txt'), 'x');
    expect(await git.isClean()).toBe(false);
  });

  it('limits cleanliness to paths', async () => {
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs', 'new.md'), 'x');
    expect(await git.isClean(['a.txt'])).toBe(true);
    expect(await git.isClean(['docs'])).toBe(false);
  });

  it('cherry-picks a commit onto the checked-out branch, aborting a conflict', async () => {
    sh(dir, 'switch', '-q', '-c', 'side');
    writeFileSync(join(dir, 'b.txt'), 'side\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'side b');
    const side = sh(dir, 'rev-parse', 'HEAD').trim();
    writeFileSync(join(dir, 'a.txt'), 'side\n');
    sh(dir, 'commit', '-q', '-am', 'side a');
    const conflicting = sh(dir, 'rev-parse', 'HEAD').trim();
    sh(dir, 'switch', '-q', 'main');
    writeFileSync(join(dir, 'a.txt'), 'main\n');
    sh(dir, 'commit', '-q', '-am', 'main a');

    const picked = await git.cherryPick(side);
    expect(picked).toEqual({ ok: true, sha: sh(dir, 'rev-parse', 'HEAD').trim() });
    expect(sh(dir, 'log', '-1', '--format=%B')).toContain(`(cherry picked from commit ${side})`);

    const failed = await git.cherryPick(conflicting);
    expect(failed.ok).toBe(false);
    expect(await git.isClean()).toBe(true);
    expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe('side b');
  });

  it('tells whether a branch is merged', async () => {
    sh(dir, 'branch', 'merged');
    sh(dir, 'checkout', '-q', '-b', 'ahead');
    writeFileSync(join(dir, 'b.txt'), 'two\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'ahead');
    sh(dir, 'checkout', '-q', 'main');
    expect(await git.isAncestor('merged', 'HEAD')).toBe(true);
    expect(await git.isAncestor('ahead', 'HEAD')).toBe(false);
    await expect(git.isAncestor('nope', 'HEAD')).rejects.toMatchObject({ code: 'git-failed' });
  });

  it('removes a clean worktree and its merged branch', async () => {
    const path = join(dir, 'wt');
    sh(dir, 'worktree', 'add', '-q', '-b', 'spec', path);
    await git.removeWorktree(path);
    await git.deleteBranch('spec');
    expect(await git.worktreeList()).toHaveLength(1);
    expect(await git.branchExists('spec')).toBe(false);
  });

  it('finishes deleting a worktree folder that something wrote into during the removal', async () => {
    const path = join(dir, 'wt');
    sh(dir, 'worktree', 'add', '-q', '-b', 'spec', path);
    // Like a daemon writing its cache while git deletes the folder: git unregisters it and fails.
    const racing = createGit(dir, async (cmd, args, opts) => {
      const result = await runCommand(cmd, args, { ...opts, env });
      if (args[0] !== 'worktree' || args[1] !== 'remove') return result;
      mkdirSync(join(path, '.nx'), { recursive: true });
      writeFileSync(join(path, '.nx', 'project-graph.json'), '{}');
      return { ...result, code: 255, stderr: `error: failed to delete '${path}'` };
    });
    await racing.removeWorktree(path);
    expect(existsSync(path)).toBe(false);
    expect(await git.worktreeList()).toHaveLength(1);
  });

  it('keeps a worktree with changes', async () => {
    const path = join(dir, 'wt');
    sh(dir, 'worktree', 'add', '-q', '-b', 'spec', path);
    writeFileSync(join(path, 'dirty.txt'), 'x');
    await expect(git.removeWorktree(path)).rejects.toMatchObject({ code: 'git-failed' });
    expect(existsSync(join(path, 'dirty.txt'))).toBe(true);
    expect(await git.worktreeList()).toHaveLength(2);
  });

  it('knows existing branches', async () => {
    expect(await git.branchExists('main')).toBe(true);
    expect(await git.branchExists('nope')).toBe(false);
  });

  it('lists changed files including untracked ones, and diff stats', async () => {
    const base = await git.head();
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
    writeFileSync(join(dir, 'new.txt'), 'n');
    expect(await git.changedFiles(base)).toEqual(['a.txt', 'new.txt']);
    await git.addAll();
    const sha = await git.commit({ subject: 's', body: '', trailers: [] });
    expect(await git.diffStat(base, sha)).toEqual({ filesChanged: 2, insertions: 2, deletions: 0 });
  });

  it('resetSoft keeps the changes staged', async () => {
    const base = await git.head();
    writeFileSync(join(dir, 'b.txt'), 'two\n');
    await git.addAll();
    await git.commit({ subject: 's', body: '', trailers: [] });
    await git.resetSoft(base);
    expect(await git.head()).toBe(base);
    expect(sh(dir, 'status', '--porcelain').trim()).toBe('A  b.txt');
  });

  it('resetIndex unstages everything and keeps the working tree', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    writeFileSync(join(dir, 'new.txt'), 'new\n');
    await git.addAll();
    await git.resetIndex();
    expect(sh(dir, 'status', '--porcelain').trim().split('\n')).toEqual(['M a.txt', '?? new.txt']);
  });

  it('parks tracked and untracked changes in a ref and cleans the worktree', async () => {
    const base = await git.head();
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'u.txt'), 'untracked\n');
    const ref = 'refs/specrun/parked/demo/SR-3';
    const sha = await git.parkChanges(ref, 'park SR-3');
    expect(sha).toBe(sh(dir, 'rev-parse', ref).trim());
    expect(await git.isClean()).toBe(true);
    expect(await git.head()).toBe(base);
    expect(sh(dir, 'show', `${ref}:a.txt`)).toBe('changed\n');
    expect(sh(dir, 'show', `${ref}:sub/u.txt`)).toBe('untracked\n');
    expect(sh(dir, 'rev-parse', `${ref}^`).trim()).toBe(base);
  });

  describe('restoreParked', () => {
    const ref = 'refs/specrun/parked/demo/SR-3';
    const park = async (): Promise<string> => {
      writeFileSync(join(dir, 'a.txt'), 'changed\n');
      writeFileSync(join(dir, 'gone.txt'), 'x\n');
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', 'gone');
      const base = await git.head();
      writeFileSync(join(dir, 'a.txt'), 'parked\n');
      writeFileSync(join(dir, 'new.txt'), 'new\n');
      rmSync(join(dir, 'gone.txt'));
      await git.parkChanges(ref, 'park');
      return base;
    };

    it('brings tracked, untracked and deleted changes back unstaged', async () => {
      const base = await park();
      expect(await git.restoreParked(ref, 'abort')).toEqual({ ok: true, conflicts: [] });
      expect(await git.head()).toBe(base);
      expect(sh(dir, 'diff', '--cached', '--name-only')).toBe('');
      expect(sh(dir, 'status', '--porcelain').trim().split('\n')).toEqual([
        'M a.txt',
        ' D gone.txt',
        '?? new.txt',
      ]);
    });

    it('applies onto a HEAD that moved with an unrelated commit', async () => {
      await park();
      writeFileSync(join(dir, 'other.txt'), 'o\n');
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', 'other');
      const head = await git.head();
      expect(await git.restoreParked(ref, 'abort')).toEqual({ ok: true, conflicts: [] });
      expect(await git.head()).toBe(head);
      expect(sh(dir, 'diff', '--cached', '--name-only')).toBe('');
      expect(sh(dir, 'show', ':a.txt')).toBe('changed\n');
    });

    const conflictingHead = async (): Promise<string> => {
      await park();
      writeFileSync(join(dir, 'a.txt'), 'diverged\n');
      sh(dir, 'commit', '-q', '-am', 'diverge');
      return git.head();
    };

    it('aborts on conflict and leaves a clean tree and the ref', async () => {
      const head = await conflictingHead();
      const parked = sh(dir, 'rev-parse', ref);
      expect(await git.restoreParked(ref, 'abort')).toEqual({ ok: false, conflicts: ['a.txt'] });
      expect(await git.isClean()).toBe(true);
      expect(await git.head()).toBe(head);
      expect(sh(dir, 'rev-parse', ref)).toBe(parked);
    });

    it('keeps conflict markers and allows a following commit', async () => {
      await conflictingHead();
      expect(await git.restoreParked(ref, 'keep')).toEqual({ ok: true, conflicts: ['a.txt'] });
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toContain('<<<<<<<');
      writeFileSync(join(dir, 'a.txt'), 'resolved\n');
      await git.addAll();
      const sha = await git.commit({ subject: 'feat: done', body: '', trailers: [] });
      expect(sha).toBe(await git.head());
    });

    it('rejects a dirty tree', async () => {
      await park();
      writeFileSync(join(dir, 'a.txt'), 'dirty\n');
      await expect(git.restoreParked(ref, 'abort')).rejects.toMatchObject({ code: 'git-failed' });
    });
  });

  it('deletes existing and missing refs', async () => {
    const ref = 'refs/specrun/parked/demo/SR-4';
    await git.updateRef(ref, await git.head());
    expect(await git.refExists(ref)).toBe(true);
    await git.deleteRef(ref);
    expect(await git.refExists(ref)).toBe(false);
    await expect(git.deleteRef(ref)).resolves.toBeUndefined();
  });

  it('commits only the given paths and leaves other changes in place', async () => {
    writeFileSync(join(dir, 'a.txt'), 'changed\n');
    sh(dir, 'add', 'a.txt');
    writeFileSync(join(dir, 'log.txt'), 'new\n');
    const message = { subject: 'chore: log', body: '', trailers: [] };
    const sha = await git.commitPaths(message, ['log.txt']);
    expect(sha).toBe(await git.head());
    expect(sh(dir, 'show', '--name-only', '--format=', 'HEAD').trim()).toBe('log.txt');
    expect(sh(dir, 'status', '--porcelain').trim()).toBe('M  a.txt');
    expect(await git.commitPaths(message, ['log.txt'])).toBeNull();
  });

  it('parkChanges returns null when clean', async () => {
    expect(await git.parkChanges('refs/specrun/parked/demo/SR-3', 'm')).toBeNull();
  });

  it('lists worktrees with branches', async () => {
    const list = await git.worktreeList();
    expect(list).toHaveLength(1);
    expect(list[0]?.branch).toBe('main');
  });

  it('throws git-failed with stderr', async () => {
    await expect(git.resetSoft('deadbeef')).rejects.toMatchObject({ code: 'git-failed' });
  });

  it('pushes to and fetches from a remote', async () => {
    const remote = mkdtempSync(join(tmpdir(), 'specrun-remote-'));
    try {
      sh(remote, 'init', '-q', '--bare', '-b', 'main');
      expect(await git.remoteExists('origin')).toBe(false);
      expect(await git.push('origin', 'main')).toMatchObject({ ok: false });
      sh(dir, 'remote', 'add', 'origin', remote);
      expect(await git.remoteExists('origin')).toBe(true);

      expect(await git.push('origin', 'main')).toEqual({ ok: true });
      expect(await git.fetchBranch('origin', 'main')).toEqual({ ok: true, sha: await git.head() });
      expect(await git.fetchBranch('origin', 'missing')).toMatchObject({ ok: false });
    } finally {
      rmSync(remote, { recursive: true, force: true });
    }
  });

  it('shows and restores files of a ref', async () => {
    const first = await git.head();
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(dir, 'docs', 'x.md'), 'x\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'docs');
    sh(dir, 'rm', '-q', '-r', 'docs');
    sh(dir, 'commit', '-q', '-m', 'gone');

    expect(await git.showFile('HEAD~1', 'docs/x.md')).toBe('x\n');
    expect(await git.showFile('HEAD', 'docs/x.md')).toBeNull();
    expect(await git.hasPath(first, 'docs')).toBe(false);
    expect(await git.listFiles('HEAD~1')).toContain('docs/x.md');
    expect(await git.listFiles('HEAD')).not.toContain('docs/x.md');
    await git.restorePaths('HEAD~1', ['docs']);
    expect(sh(dir, 'status', '--porcelain')).toBe('A  docs/x.md\n');
  });

  it('commits a file on a branch that is not checked out', async () => {
    mkdirSync(join(dir, 'docs', 'demo'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'demo', 'events.jsonl'), 'one\n');
    writeFileSync(join(dir, 'docs', 'other.md'), 'keep\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'spec');
    sh(dir, 'branch', 'feature');
    const before = sh(dir, 'rev-parse', 'feature').trim();

    const sha = await git.commitFileOnBranch('feature', 'docs/demo/events.jsonl', 'one\ntwo\n', {
      subject: 'chore: log',
      body: '',
      trailers: ['X: y'],
    });
    expect(sh(dir, 'rev-parse', 'feature').trim()).toBe(sha);
    expect(sh(dir, 'rev-parse', `${sha}~1`).trim()).toBe(before);
    expect(sh(dir, 'show', `${sha}:docs/demo/events.jsonl`)).toBe('one\ntwo\n');
    expect(sh(dir, 'show', `${sha}:docs/other.md`)).toBe('keep\n');
    expect(sh(dir, 'ls-tree', '-r', '--name-only', sha)).toBe(
      'a.txt\ndocs/demo/events.jsonl\ndocs/other.md\n',
    );
    expect(sh(dir, 'log', '-1', '--format=%B', sha)).toBe('chore: log\n\nX: y\n\n');
    expect(sh(dir, 'status', '--porcelain')).toBe('');
  });

  describe('merge commits and spec tags', () => {
    const commitFile = (name: string, content: string): string => {
      writeFileSync(join(dir, name), content);
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', `add ${name}`);
      return sh(dir, 'rev-parse', 'HEAD').trim();
    };
    const parents = (ref: string): string[] =>
      sh(dir, 'rev-list', '--parents', '-n', '1', ref).trim().split(' ').slice(1);

    const specBranchAhead = (): string => {
      sh(dir, 'switch', '-q', '-c', 'specrun/invoice-export');
      const tip = commitFile('export.ts', 'export const format = "csv";\n');
      sh(dir, 'switch', '-q', 'main');
      return tip;
    };

    it("'no-ff' makes a merge commit where a fast-forward was possible", async () => {
      const tip = specBranchAhead();
      const before = sh(dir, 'rev-parse', 'HEAD').trim();
      expect(await git.merge('specrun/invoice-export', 'no-ff')).toEqual({ ok: true });
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe(
        "Merge branch 'specrun/invoice-export'",
      );
    });

    it('amends the staged change into a merge commit, keeping its parents and message', async () => {
      const tip = specBranchAhead();
      const before = sh(dir, 'rev-parse', 'HEAD').trim();
      await git.merge('specrun/invoice-export', 'no-ff');
      const merged = sh(dir, 'rev-parse', 'HEAD').trim();
      writeFileSync(join(dir, 'export.ts'), 'export const format = "json";\n');
      sh(dir, 'add', '-A');

      const amended = await git.amend();
      expect(amended).toBe(sh(dir, 'rev-parse', 'HEAD').trim());
      expect(amended).not.toBe(merged);
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(sh(dir, 'log', '-1', '--format=%s').trim()).toBe(
        "Merge branch 'specrun/invoice-export'",
      );
      expect(sh(dir, 'show', 'HEAD:export.ts')).toBe('export const format = "json";\n');
      expect(sh(dir, 'status', '--porcelain')).toBe('');
    });

    it('reads no tag, sets a lightweight tag and moves it', async () => {
      const first = sh(dir, 'rev-parse', 'HEAD').trim();
      expect(await git.tagTarget('spec/invoice-export')).toBeNull();
      await git.setTag('spec/invoice-export', first);
      expect(await git.tagTarget('spec/invoice-export')).toBe(first);
      expect(sh(dir, 'cat-file', '-t', 'refs/tags/spec/invoice-export').trim()).toBe('commit');

      const second = commitFile('b.txt', 'two\n');
      await git.setTag('spec/invoice-export', second);
      expect(await git.tagTarget('spec/invoice-export')).toBe(second);
      expect(sh(dir, 'cat-file', '-t', 'refs/tags/spec/invoice-export').trim()).toBe('commit');
    });

    it('finds the merge commit of a no-ff merge with later commits on top', async () => {
      specBranchAhead();
      commitFile('b.txt', 'main moved on\n');
      await git.merge('specrun/invoice-export', 'no-ff');
      const mergeCommit = sh(dir, 'rev-parse', 'HEAD').trim();
      commitFile('c.txt', 'after the merge\n');
      commitFile('d.txt', 'later still\n');
      expect(await git.mergePoint('specrun/invoice-export')).toBe(mergeCommit);
    });

    it('finds the branch tip after a fast-forward by hand with later commits on top', async () => {
      const tip = specBranchAhead();
      sh(dir, 'merge', '-q', '--ff-only', 'specrun/invoice-export');
      commitFile('c.txt', 'after the merge\n');
      expect(await git.mergePoint('specrun/invoice-export')).toBe(tip);
    });

    it('returns null when HEAD does not contain the branch', async () => {
      specBranchAhead();
      expect(await git.mergePoint('specrun/invoice-export')).toBeNull();
    });
  });

  describe('oldestCommitAdding', () => {
    const addFile = (path: string): string => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), 'x\n');
      sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', `add ${path}`);
      return sh(dir, 'rev-parse', 'HEAD').trim();
    };

    it('returns the oldest of several additions', async () => {
      const first = addFile('specs/alpha/tasks.yaml');
      addFile('specs/beta/tasks.yaml');
      expect(
        await git.oldestCommitAdding(['specs/beta/tasks.yaml', 'specs/alpha/tasks.yaml']),
      ).toBe(first);
    });

    it('finds a path deleted since', async () => {
      const added = addFile('specs/alpha/tasks.yaml');
      sh(dir, 'rm', '-q', '-r', 'specs');
      sh(dir, 'commit', '-q', '-m', 'archive');
      expect(await git.oldestCommitAdding(['specs/alpha/tasks.yaml'])).toBe(added);
    });

    it('returns null for an unknown path or no paths', async () => {
      expect(await git.oldestCommitAdding(['specs/unknown/tasks.yaml'])).toBeNull();
      expect(await git.oldestCommitAdding([])).toBeNull();
    });
  });
});
