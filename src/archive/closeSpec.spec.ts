import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { writeAdr, writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { improveFinishedFields, improvementFinding } from '../../test/fixtures/improve.js';
import { eventLine, makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { generateIndex, writeIndexes } from '../index/syncIndex.js';
import { createVerifyLock, verifyLockFile } from '../verify/verifyLock.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import {
  closeSpec,
  type CloseDeps,
  type CloseOptions,
  type CloseResult,
  type CloseStep,
  type MergeConflict,
} from './closeSpec.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
/** Every git command closeSpec ran, joined by spaces. */
let gitCalls: string[] = [];
const run: ProcessRunner = (cmd, args, opts) => {
  if (cmd === 'git') gitCalls.push(args.join(' '));
  return runCommand(cmd, args, { ...opts, env });
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

let repo: string;
let worktree: string;

beforeEach(() => {
  gitCalls = [];
  repo = makeTempRepo();
  rmSync(join(repo, '.git'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeDemoSpec(repo);
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'spec');
  worktree = join(repo, '.specrun', 'worktrees', 'demo');
  git(repo, 'worktree', 'add', '-q', '-b', 'specrun/demo', worktree);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

/** Both tasks done on the spec branch, plus a code change in `file`. */
function finishTasks(
  cwd: string,
  events = doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1),
): void {
  writeFileSync(join(cwd, 'specrun', 'specs', 'demo', 'events.jsonl'), events);
  writeFileSync(join(cwd, 'feature.txt'), 'feature\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'feat: demo (D-1)');
}

async function close(
  options: Partial<CloseOptions> = {},
  config: Config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] }),
  resolveConflicts?: CloseDeps['resolveConflicts'],
): Promise<{ result: CloseResult; steps: CloseStep[] }> {
  const steps: CloseStep[] = [];
  const result = await closeSpec(
    { spec: 'demo', force: false, ...options },
    {
      repoRoot: repo,
      config,
      run,
      now: () => new Date('2026-11-13T10:00:00.000Z'),
      isAlive: () => false,
      onProgress: (step) => void steps.push(step),
      ...(resolveConflicts === undefined ? {} : { resolveConflicts }),
    },
  );
  return { result, steps };
}

const indexConfig = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });

/** Commits an ADR in `cwd` together with the index generated from it. */
function commitAdr(cwd: string, id: string, title: string): void {
  writeAdr(cwd, indexConfig, id, title);
  writeIndexes(cwd, indexConfig);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', `docs: ${title}`);
}

const archived = (): boolean =>
  existsSync(join(repo, 'specrun', 'specs', 'archive', 'demo', 'README.md'));
const branches = (): string => git(repo, 'branch', '--list');

describe('closeSpec', () => {
  it('merges with a merge commit, skips verify and archives, removing the worktree and branch', async () => {
    finishTasks(worktree);
    const { result, steps } = await close();

    expect(result).toMatchObject({ into: 'main', merge: 'merge-commit', commits: 1, verify: null });
    expect(git(repo, 'log', '-1', '--format=%P', 'HEAD~1').split(' ')).toHaveLength(2);
    expect(result.archive.removed).toEqual({
      worktree: '.specrun/worktrees/demo',
      branch: 'specrun/demo',
    });
    expect(steps.map((s) => s.step)).toEqual(['merge', 'archive']);
    expect(archived()).toBe(true);
    expect(existsSync(join(repo, 'feature.txt'))).toBe(true);
    expect(existsSync(worktree)).toBe(false);
    expect(branches()).not.toContain('specrun/demo');
  });

  it('verifies a real merge before archiving', async () => {
    finishTasks(worktree);
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');

    const { result, steps } = await close();
    expect(result.merge).toBe('merge-commit');
    expect(result.verify?.ok).toBe(true);
    expect(steps.map((s) => s.step)).toEqual(['merge', 'verify', 'verify-step', 'archive']);
    expect(git(repo, 'log', '-1', '--format=%P', 'HEAD~1').split(' ')).toHaveLength(2);
  });

  describe('spec tags (TGD-3)', () => {
    const divergeMain = (): void => {
      writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'meanwhile');
    };
    const tagged = (): string => git(repo, 'rev-parse', 'refs/tags/spec/demo^{commit}');

    it('tags the merge commit of a verified merge; the archive commit comes after it', async () => {
      finishTasks(worktree);
      divergeMain();

      const { result } = await close();
      const mergeCommit = git(repo, 'rev-parse', 'HEAD~1');
      expect(result.verify?.ok).toBe(true);
      expect(result.tags).toEqual([{ tag: 'spec/demo', commit: mergeCommit, movedFrom: null }]);
      expect(tagged()).toBe(mergeCommit);
      expect(git(repo, 'log', '-1', '--format=%P', mergeCommit).split(' ')).toHaveLength(2);
      expect(git(repo, 'log', '-1', '--format=%P', 'HEAD')).toBe(mergeCommit);
      expect(git(repo, 'cat-file', '-t', 'refs/tags/spec/demo')).toBe('commit');
    });

    it('sets no tag on a red verify and tags the merge commit when the close runs again', async () => {
      finishTasks(worktree);
      divergeMain();

      await expect(
        close({}, ConfigSchema.parse({ verify: [{ name: 'check', command: 'exit 1' }] })),
      ).rejects.toThrow('Verify failed');
      expect(git(repo, 'tag', '--list')).toBe('');
      const mergeCommit = git(repo, 'rev-parse', 'HEAD');

      const { result } = await close();
      expect(result.merge).toBe('already');
      expect(result.tags).toEqual([{ tag: 'spec/demo', commit: mergeCommit, movedFrom: null }]);
      expect(tagged()).toBe(mergeCommit);
    });

    it('moves an existing spec tag that points elsewhere and reports its old commit', async () => {
      const old = git(repo, 'rev-parse', 'HEAD');
      git(repo, 'tag', 'spec/demo', old);
      finishTasks(worktree);

      const { result } = await close();
      const mergeCommit = git(repo, 'rev-parse', 'HEAD~1');
      expect(result.tags).toEqual([{ tag: 'spec/demo', commit: mergeCommit, movedFrom: old }]);
      expect(tagged()).toBe(mergeCommit);
    });

    it('merges with a merge commit but sets no tag with tagOnClose: false', async () => {
      finishTasks(worktree);
      const config = ConfigSchema.parse({
        verify: [{ name: 'ok', command: 'true' }],
        tagOnClose: false,
      });

      const { result } = await close({}, config);
      expect(result).toMatchObject({ merge: 'merge-commit', tags: [] });
      expect(git(repo, 'log', '-1', '--format=%P', 'HEAD~1').split(' ')).toHaveLength(2);
      expect(git(repo, 'tag', '--list')).toBe('');
    });
  });

  it('adds the verifyFinal steps after a real merge', async () => {
    finishTasks(worktree);
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');

    const config = ConfigSchema.parse({
      verify: [{ name: 'ok', command: 'true' }],
      verifyFinal: [{ name: 'all', command: 'true' }],
    });
    const { result } = await close({}, config);
    expect(result.verify?.steps.map((s) => s.name)).toEqual(['ok', 'all']);
  });

  it("runs only the steps of the spec's projects and the global ones after a merge", async () => {
    const specFile = join(worktree, 'specrun', 'specs', 'demo', 'tasks.yaml');
    writeFileSync(specFile, `projects: [storefront]\n${readFileSync(specFile, 'utf8')}`);
    finishTasks(worktree);
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');

    const config = ConfigSchema.parse({
      projects: [
        { name: 'storefront', root: 'apps/storefront' },
        { name: 'backoffice', root: 'apps/backoffice' },
      ],
      verify: [
        { name: 'storefront-lint', command: 'true', projects: ['storefront'] },
        { name: 'typecheck', command: 'true' },
        { name: 'backoffice-lint', command: 'exit 1', projects: ['backoffice'] },
      ],
      verifyFinal: [
        { name: 'backoffice-e2e', command: 'exit 1', projects: ['backoffice'] },
        { name: 'storefront-e2e', command: 'true', projects: ['storefront'] },
      ],
    });
    const { result } = await close({}, config);
    expect(result.verify?.steps.map((s) => s.name)).toEqual([
      'storefront-lint',
      'typecheck',
      'storefront-e2e',
    ]);
  });

  it('ends without a merge when the wait for the verify lock is aborted (CTD-13)', async () => {
    finishTasks(worktree);
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');
    const lockFile = verifyLockFile(join(repo, '.test-home'));
    mkdirSync(dirname(lockFile), { recursive: true });
    writeFileSync(lockFile, '4242\n');
    const before = { head: git(repo, 'rev-parse', 'HEAD'), branches: branches() };
    const controller = new AbortController();

    const closing = closeSpec(
      { spec: 'demo', force: false },
      {
        repoRoot: repo,
        config: indexConfig,
        run,
        now: () => new Date('2026-11-13T10:00:00.000Z'),
        isAlive: () => false,
        verifyLock: createVerifyLock({
          file: lockFile,
          pid: 1,
          isAlive: (pid) => pid === 4242,
          clock: createFakeClock(new Date('2026-11-13T10:00:00.000Z')),
        }),
        signal: controller.signal,
        onProgress: (step) => {
          if (step.step === 'verify-wait') controller.abort();
        },
      },
    );

    await expect(closing).rejects.toThrow('verify wait interrupted — nothing merged');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(before.head);
    expect(branches()).toBe(before.branches);
    expect(existsSync(worktree)).toBe(true);
    expect(archived()).toBe(false);
    expect(readFileSync(lockFile, 'utf8')).toBe('4242\n');
  });

  it('refuses while a run holds the lock', async () => {
    mkdirSync(join(repo, '.specrun', 'locks'), { recursive: true });
    writeFileSync(join(repo, '.specrun', 'locks', 'demo.lock'), '4242');
    await expect(
      closeSpec(
        { spec: 'demo', force: false },
        { repoRoot: repo, config: indexConfig, run, now: () => new Date(), isAlive: () => true },
      ),
    ).rejects.toMatchObject({
      code: 'locked',
      details: ['let it finish or stop it before closing'],
    });
  });

  it('keeps the merge but does not archive when verify is red', async () => {
    finishTasks(worktree);
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');

    await expect(
      close({}, ConfigSchema.parse({ verify: [{ name: 'check', command: 'exit 1' }] })),
    ).rejects.toThrow('Verify failed after merging specrun/demo into main');
    expect(git(repo, 'merge-base', '--is-ancestor', 'specrun/demo', 'HEAD')).toBe('');
    expect(archived()).toBe(false);
  });

  it('refuses unfinished tasks and a dirty checkout before merging', async () => {
    finishTasks(worktree, doneTask('D-1', 5, 0.1));
    const head = git(repo, 'rev-parse', 'HEAD');
    await expect(close()).rejects.toThrow('has unfinished tasks');

    finishTasks(worktree);
    writeFileSync(join(repo, 'shared.txt'), 'edited\n');
    await expect(close()).rejects.toThrow('has changes');
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('refuses unreviewed findings before merging, unless forced', async () => {
    const completed = eventLine({
      t: 'task.completed',
      task: 'D-1',
      sessionId: null,
      payload: {
        summary: 'Added the order export',
        commitMessage: 'feat: order export',
        notes: [],
        deviations: [{ kind: 'scope', what: 'added a CSV header', why: 'importers need it' }],
      },
    });
    finishTasks(
      worktree,
      doneTask('D-1', 5, 0.1, completed) +
        doneTask('D-2', 5, 0.1) +
        eventLine(
          improveFinishedFields('reported', [improvementFinding('Extract pricing policy')]),
        ),
    );
    const head = git(repo, 'rev-parse', 'HEAD');

    await expect(close()).rejects.toMatchObject({
      summary: 'Cannot close demo: 1 unreviewed deviation, 1 unreviewed improvement',
      details: ['Run `specrun review demo` first, or close with --force.'],
    });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);

    const { result } = await close({ force: true });
    expect(result.unreviewed).toEqual({ deviations: 1, improvements: 1 });
    expect(archived()).toBe(true);
  });

  it('refuses a proposed ADR of the spec before merging, unless forced', async () => {
    finishTasks(worktree);
    writeAdrOfSpecs(worktree, indexConfig, 'quest-state-machine', 'proposed', ['demo']);
    writeAdrOfSpecs(worktree, indexConfig, 'loot-tables', 'accepted', ['demo']);
    writeAdrOfSpecs(worktree, indexConfig, 'zone-map', 'proposed', ['other']);
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-q', '-m', 'docs: adrs');
    const head = git(repo, 'rev-parse', 'HEAD');

    await expect(close()).rejects.toMatchObject({
      summary: 'Cannot close demo: 1 ADR still proposed (quest-state-machine).',
      details: ['Run `specrun review demo` first, or close with --force.'],
    });
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(archived()).toBe(false);

    const { result } = await close({ force: true });
    expect(result.proposedAdrs).toEqual(['quest-state-machine']);
    expect(archived()).toBe(true);
  });

  it('is not blocked by accepted or other-spec ADRs', async () => {
    finishTasks(worktree);
    writeAdrOfSpecs(worktree, indexConfig, 'loot-tables', 'accepted', ['demo']);
    writeAdrOfSpecs(worktree, indexConfig, 'zone-map', 'proposed', ['other']);
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-q', '-m', 'docs: adrs');
    const { result } = await close();
    expect(result.proposedAdrs).toEqual([]);
  });

  it('aborts a conflicting merge and leaves the checkout as it was', async () => {
    writeFileSync(join(worktree, 'shared.txt'), 'branch\n');
    finishTasks(worktree);
    writeFileSync(join(repo, 'shared.txt'), 'main\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'conflict');

    await expect(close()).rejects.toThrow('Merging specrun/demo into main failed (aborted)');
    expect(git(repo, 'status', '--porcelain')).toBe('');
    expect(archived()).toBe(false);
  });

  describe('with a conflict resolver', () => {
    beforeEach(() => {
      writeFileSync(join(worktree, 'shared.txt'), 'branch\n');
      finishTasks(worktree);
      writeFileSync(join(repo, 'shared.txt'), 'main\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'conflict');
    });

    it('hands the conflicted merge over, then verifies and archives the commit', async () => {
      const seen: MergeConflict[] = [];
      const { result, steps } = await close({}, undefined, (conflict) => {
        seen.push(conflict);
        writeFileSync(join(conflict.cwd, 'shared.txt'), 'main\nbranch\n');
        git(conflict.cwd, 'add', 'shared.txt');
        git(conflict.cwd, 'commit', '-q', '--no-edit');
        return Promise.resolve();
      });

      expect(seen).toEqual([
        {
          branch: 'specrun/demo',
          into: 'main',
          conflicts: ['shared.txt'],
          cwd: repo,
          again: 'specrun close demo',
          projects: null,
        },
      ]);
      expect(result).toMatchObject({ merge: 'merge-commit', resolved: ['shared.txt'] });
      expect(result.verify?.ok).toBe(true);
      expect(steps.map((s) => s.step)).toEqual([
        'merge',
        'resolve',
        'verify',
        'verify-step',
        'archive',
      ]);
      expect(archived()).toBe(true);
    });

    it('aborts a merge the resolver left unresolved', async () => {
      await expect(close({}, undefined, () => Promise.resolve())).rejects.toThrow(
        'The conflicts merging specrun/demo into main were not resolved (aborted)',
      );
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(archived()).toBe(false);
    });

    it('aborts the merge when the resolver fails', async () => {
      await expect(
        close({}, undefined, () => Promise.reject(new Error('claude not found'))),
      ).rejects.toThrow('claude not found');
      expect(git(repo, 'status', '--porcelain')).toBe('');
      expect(archived()).toBe(false);
    });
  });

  describe('when the generated index conflicts (IXD-12)', () => {
    beforeEach(() => {
      commitAdr(repo, 'json-api', 'The API speaks JSON');
      git(worktree, 'merge', '-q', '--ff-only', 'main');
      commitAdr(worktree, 'yaml-export', 'Export is a YAML folder');
    });

    it('regenerates an index-only conflict and merges without a resolver session', async () => {
      finishTasks(worktree);
      commitAdr(repo, 'release-notes', 'Release notes come from commits');

      const { result, steps } = await close({}, indexConfig, () =>
        Promise.reject(new Error('no session expected')),
      );

      expect(result).toMatchObject({ merge: 'merge-commit', resolved: [] });
      expect(result.verify?.ok).toBe(true);
      expect(steps.map((s) => s.step)).toEqual(['merge', 'verify', 'verify-step', 'archive']);
      expect(readFileSync(join(repo, indexConfig.indexFile), 'utf8')).toBe(
        generateIndex(repo, indexConfig)?.text,
      );
      expect(git(repo, 'log', '-1', '--format=%P', 'HEAD~1').split(' ')).toHaveLength(2);
      // The index did conflict: specrun staged it and concluded the merge.
      expect(gitCalls).toContain(`add -- ${indexConfig.indexFile}`);
      expect(gitCalls).toContain('commit -q --no-edit');
    });

    describe('together with another file', () => {
      beforeEach(() => {
        writeFileSync(join(worktree, 'shared.txt'), 'branch\n');
        finishTasks(worktree);
        writeFileSync(join(repo, 'shared.txt'), 'main\n');
        commitAdr(repo, 'release-notes', 'Release notes come from commits');
      });

      it('hands only the other file to the resolver', async () => {
        const seen: string[][] = [];
        const { result } = await close({}, indexConfig, (conflict) => {
          seen.push(conflict.conflicts);
          writeFileSync(join(conflict.cwd, 'shared.txt'), 'main\nbranch\n');
          git(conflict.cwd, 'add', 'shared.txt');
          git(conflict.cwd, 'commit', '-q', '--no-edit');
          return Promise.resolve();
        });

        expect(seen).toEqual([['shared.txt']]);
        expect(gitCalls).toContain(`add -- ${indexConfig.indexFile}`);
        expect(gitCalls).not.toContain('commit -q --no-edit');
        expect(result).toMatchObject({ merge: 'merge-commit', resolved: ['shared.txt'] });
        expect(readFileSync(join(repo, indexConfig.indexFile), 'utf8')).toBe(
          generateIndex(repo, indexConfig)?.text,
        );
      });

      it('aborts without a resolver, leaving the checkout unchanged', async () => {
        const head = git(repo, 'rev-parse', 'HEAD');
        const closing = close({}, indexConfig);
        await expect(closing).rejects.toThrow('Merging specrun/demo into main failed (aborted)');
        await expect(closing).rejects.toMatchObject({
          details: expect.arrayContaining(['conflicted: shared.txt']) as unknown,
        });
        expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
        expect(git(repo, 'status', '--porcelain')).toBe('');
        expect(archived()).toBe(false);
      });
    });
  });

  it('switches a checkout left on the spec branch back to main and deletes the branch', async () => {
    git(repo, 'worktree', 'remove', worktree);
    git(repo, 'switch', '-q', 'specrun/demo');
    finishTasks(repo);

    const { result } = await close();
    expect(result).toMatchObject({
      into: 'main',
      merge: 'merge-commit',
      deletedBranch: 'specrun/demo',
    });
    expect(git(repo, 'branch', '--show-current')).toBe('main');
    expect(branches()).not.toContain('specrun/demo');
    expect(archived()).toBe(true);
  });
});
