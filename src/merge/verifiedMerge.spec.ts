import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { writeAdr } from '../../test/fixtures/adr.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { writeIndexes } from '../index/syncIndex.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { createVerifyLock, verifyLockFile, type VerifyLock } from '../verify/verifyLock.js';
import type { MergeConflict, Resolver, ResolverOutcome } from './resolver.js';
import {
  verifiedMerge,
  type MergeStep,
  type VerifiedMergeInput,
  type VerifiedMergeResult,
} from './verifiedMerge.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
/** Every git command the module ran, joined by spaces. */
let gitCalls: string[] = [];
const run: ProcessRunner = (cmd, args, opts) => {
  if (cmd === 'git') gitCalls.push(args.join(' '));
  return runCommand(cmd, args, { ...opts, env });
};
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

const BRANCH = 'specrun/invoice-export';
const green = ConfigSchema.parse({ verify: [{ name: 'typecheck', command: 'true' }] });
const red = ConfigSchema.parse({ verify: [{ name: 'typecheck', command: 'exit 1' }] });

let repo: string;
let steps: MergeStep[];

beforeEach(() => {
  gitCalls = [];
  steps = [];
  repo = mkdtempSync(join(tmpdir(), 'specrun-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n.home/\n');
  writeFileSync(join(repo, 'shared.txt'), 'base\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'chore: initial commit');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function commitFile(name: string, content: string, message = `feat: ${name}`): string {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), content);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

/** The spec branch one commit ahead of main (`file`); main stays checked out. Returns its tip. */
function branchAhead(file = 'export.ts', content = 'export const format = "csv";\n'): string {
  git(repo, 'switch', '-q', '-c', BRANCH);
  const tip = commitFile(file, content);
  git(repo, 'switch', '-q', 'main');
  return tip;
}

/** main moves on, so the spec branch no longer fast-forwards. */
function divergeMain(file = 'changelog.md', content = '# Changelog\n'): string {
  return commitFile(file, content);
}

/** Both sides change `shared.txt`: a real conflict. Returns the branch tip. */
function conflictingBranch(): string {
  const tip = branchAhead('shared.txt', 'branch\n');
  divergeMain('shared.txt', 'main\n');
  return tip;
}

const head = (): string => git(repo, 'rev-parse', 'HEAD');
const parents = (ref: string): string[] =>
  git(repo, 'rev-list', '--parents', '-n', '1', ref).split(' ').slice(1);
const mergeInProgress = (): boolean => existsSync(join(repo, '.git', 'MERGE_HEAD'));
const porcelain = (): string => git(repo, 'status', '--porcelain');
const tags = (): string => git(repo, 'tag', '--list');

function input(overrides: Partial<VerifiedMergeInput> = {}): VerifiedMergeInput {
  return {
    cwd: repo,
    ref: BRANCH,
    label: BRANCH,
    target: { kind: 'pick', into: undefined },
    mode: 'merge-commit',
    projects: null,
    onRed: { kind: 'keep', hint: 'fix and commit, then run specrun close invoice-export again' },
    again: 'specrun close invoice-export',
    byHand: `merge it by hand (git merge ${BRANCH}), then run specrun close invoice-export again`,
    resolver: null,
    verifyLock: undefined,
    tags: ['invoice-export'],
    logFile: join(repo, '.specrun', 'logs', 'invoice-export', 'close-verify.log'),
    onProgress: (step) => void steps.push(step),
    ...overrides,
  };
}

async function merge(
  overrides: Partial<VerifiedMergeInput> = {},
  config: Config = green,
): Promise<Extract<VerifiedMergeResult, { kind: 'merged' }>> {
  const result = await verifiedMerge(input(overrides), { config, run });
  if (result.kind !== 'merged') throw new Error(`expected a merge, got ${result.how}`);
  return result;
}

/** A resolver that records what it got and runs `act` in the conflicted checkout. */
function fakeResolver(
  act: (conflict: MergeConflict) => ResolverOutcome | Promise<ResolverOutcome>,
): Resolver & { seen: MergeConflict[] } {
  const seen: MergeConflict[] = [];
  return {
    by: 'a specrun session',
    seen,
    resolve: async (conflict) => {
      seen.push(conflict);
      return act(conflict);
    },
  };
}

/** Resolves the `shared.txt` conflict in the working tree, leaving the merge in progress. */
function resolveShared(conflict: MergeConflict): ResolverOutcome {
  writeFileSync(join(conflict.cwd, 'shared.txt'), 'main\nbranch\n');
  return { kind: 'resolved' };
}

const expectedConflict = (): MergeConflict => ({
  cwd: repo,
  branch: BRANCH,
  into: 'main',
  conflicts: ['shared.txt'],
  again: 'specrun close invoice-export',
  checks: ['true'],
});

/** The other process holding the machine's verify lock (pid 4242, alive). */
function lockHeldByOther(): { file: string; verifyLock: VerifyLock } {
  const file = verifyLockFile(join(repo, '.home'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '4242\n');
  const verifyLock = createVerifyLock({
    file,
    pid: 4300,
    isAlive: (pid) => pid === 4242,
    clock: createFakeClock(new Date('2026-12-09T10:00:00.000Z')),
  });
  return { file, verifyLock };
}

describe('verifiedMerge', () => {
  describe('target', () => {
    it('picks the checked-out branch by default and verifies the merge commit', async () => {
      const tip = branchAhead();
      const before = divergeMain();

      const result = await merge();
      expect(result).toMatchObject({
        kind: 'merged',
        branch: BRANCH,
        into: 'main',
        merge: 'merge-commit',
        commits: 1,
        resolved: [],
      });
      expect(result.verify?.ok).toBe(true);
      expect(steps.map((s) => s.step)).toEqual(['merge', 'verify', 'verify-step']);
      expect(steps[0]).toEqual({ step: 'merge', branch: BRANCH, into: 'main', commits: 1 });
      expect(parents('HEAD')).toEqual([before, tip]);
    });

    it('switches to the branch named with --into', async () => {
      git(repo, 'branch', 'release/2026-12');
      const mainBefore = head();
      const tip = branchAhead();

      const result = await merge({ target: { kind: 'pick', into: 'release/2026-12' } });
      expect(result).toMatchObject({ into: 'release/2026-12', merge: 'merge-commit' });
      expect(git(repo, 'branch', '--show-current')).toBe('release/2026-12');
      expect(parents('HEAD')).toEqual([mainBefore, tip]);
      expect(git(repo, 'rev-parse', 'main')).toBe(mainBefore);
    });

    it('picks main when the checkout is on the merged branch', async () => {
      branchAhead();
      git(repo, 'switch', '-q', BRANCH);

      const result = await merge();
      expect(result.into).toBe('main');
      expect(git(repo, 'branch', '--show-current')).toBe('main');
    });

    it('refuses to merge a branch into itself', async () => {
      branchAhead();
      await expect(merge({ target: { kind: 'pick', into: BRANCH } })).rejects.toMatchObject({
        code: 'git-failed',
        summary: `Cannot merge ${BRANCH} into itself`,
      });
    });

    it('refuses a target branch that does not exist', async () => {
      branchAhead();
      await expect(
        merge({ target: { kind: 'pick', into: 'release/2027-01' } }),
      ).rejects.toMatchObject({
        code: 'git-failed',
        summary: 'Branch release/2027-01 does not exist',
      });
      expect(git(repo, 'branch', '--show-current')).toBe('main');
    });

    it('merges a sha into the current branch without switching', async () => {
      git(repo, 'switch', '-q', '-c', 'specrun/all');
      git(repo, 'switch', '-q', 'main');
      const base = divergeMain();
      git(repo, 'switch', '-q', 'specrun/all');

      const result = await merge({
        ref: base,
        label: 'main',
        target: { kind: 'current' },
        mode: 'fast-forward',
        tags: [],
      });
      expect(result).toMatchObject({ branch: 'main', into: 'specrun/all', merge: 'fast-forward' });
      expect(git(repo, 'branch', '--show-current')).toBe('specrun/all');
      expect(head()).toBe(base);
    });
  });

  it('merges nothing for a branch merged before, but still tags it', async () => {
    const tip = branchAhead();
    git(repo, 'merge', '-q', '--ff-only', BRANCH);

    const result = await merge();
    expect(result).toMatchObject({ merge: 'already', commits: 0, verify: null });
    expect(result.tags).toEqual([{ tag: 'spec/invoice-export', commit: tip, movedFrom: null }]);
    expect(steps).toEqual([]);
    expect(head()).toBe(tip);
  });

  describe('mode', () => {
    it('fast-forwards a tip tree in fast-forward mode, without verify', async () => {
      const tip = branchAhead();
      const result = await merge({ mode: 'fast-forward' }, red);
      expect(result).toMatchObject({ merge: 'fast-forward', verify: null });
      expect(head()).toBe(tip);
      expect(gitCalls).toContain(`merge -q --ff-only ${BRANCH}`);
    });

    it('makes a merge commit in fast-forward mode when the branches diverged', async () => {
      const tip = branchAhead();
      const before = divergeMain();
      const result = await merge({ mode: 'fast-forward' });
      expect(result.merge).toBe('merge-commit');
      expect(result.verify?.ok).toBe(true);
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(gitCalls).toContain(`merge -q --no-edit ${BRANCH}`);
    });

    it('makes a merge commit of a tip tree in merge-commit mode, without verify or lock', async () => {
      const tip = branchAhead();
      const before = head();
      const { file, verifyLock } = lockHeldByOther();

      const result = await merge({ verifyLock }, red);
      expect(result).toMatchObject({ merge: 'merge-commit', verify: null });
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(steps.map((s) => s.step)).toEqual(['merge']);
      expect(readFileSync(file, 'utf8')).toBe('4242\n');
    });
  });

  describe('verify lock (VMD-3)', () => {
    it('holds the lock before the merge and releases it after the verify', async () => {
      branchAhead();
      divergeMain();
      const file = verifyLockFile(join(repo, '.home'));
      const verifyLock = createVerifyLock({
        file,
        pid: 4300,
        isAlive: () => true,
        clock: createFakeClock(new Date('2026-12-09T10:00:00.000Z')),
      });
      const holderAtMerge: string[] = [];

      await merge({
        verifyLock,
        onProgress: (step) => {
          if (step.step === 'merge') holderAtMerge.push(readFileSync(file, 'utf8').trim());
        },
      });
      expect(holderAtMerge).toEqual(['4300']);
      expect(existsSync(file)).toBe(false);
    });

    it('ends interrupted with the repo untouched when the wait is aborted', async () => {
      branchAhead();
      const before = divergeMain();
      const { file, verifyLock } = lockHeldByOther();
      const controller = new AbortController();

      const result = await verifiedMerge(
        input({
          verifyLock,
          signal: controller.signal,
          onProgress: (step) => {
            steps.push(step);
            if (step.step === 'verify-wait') controller.abort();
          },
        }),
        { config: green, run },
      );
      expect(result).toEqual({ kind: 'ended', how: 'interrupted' });
      expect(steps).toEqual([{ step: 'verify-wait', pid: 4242 }]);
      expect(gitCalls.some((call) => call.startsWith('merge '))).toBe(false);
      expect(head()).toBe(before);
      expect(mergeInProgress()).toBe(false);
      expect(porcelain()).toBe('');
      expect(readFileSync(file, 'utf8')).toBe('4242\n');
    });
  });

  describe('red verify (VMD-6)', () => {
    it('keeps the merge and throws spec-invalid with the hint', async () => {
      branchAhead();
      divergeMain();
      const merging = merge({}, red);
      await expect(merging).rejects.toMatchObject({
        code: 'spec-invalid',
        summary: `Verify failed after merging ${BRANCH} into main`,
      });
      const error = (await merging.catch((e: unknown) => e)) as { details: string[] };
      expect(error.details.at(-1)).toBe(
        'fix and commit, then run specrun close invoice-export again',
      );
      expect(error.details[0]).toBe('Step "typecheck" failed:');
      expect(parents('HEAD')).toHaveLength(2);
      expect(tags()).toBe('');
    });

    it('undoes the merge and throws git-failed with the hint', async () => {
      branchAhead();
      const before = divergeMain();
      const merging = merge({ onRed: { kind: 'undo', hint: 'fix it on main' } }, red);
      await expect(merging).rejects.toMatchObject({
        code: 'git-failed',
        summary: `Verify failed after merging ${BRANCH} into main (merge undone)`,
      });
      const error = (await merging.catch((e: unknown) => e)) as { details: string[] };
      expect(error.details.at(-1)).toBe('fix it on main');
      expect(head()).toBe(before);
      expect(porcelain()).toBe('');
      expect(tags()).toBe('');
    });
  });

  describe('conflicts (VMD-4)', () => {
    const indexConfig = ConfigSchema.parse({ verify: [{ name: 'typecheck', command: 'true' }] });
    const commitAdr = (id: string, title: string): void => {
      writeAdr(repo, indexConfig, id, title);
      writeIndexes(repo, indexConfig);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', `docs: ${title}`);
    };

    it('regenerates an index-only conflict and merges without the resolver', async () => {
      commitAdr('json-api', 'The API speaks JSON');
      git(repo, 'switch', '-q', '-c', BRANCH);
      commitAdr('yaml-export', 'Export is a YAML folder');
      git(repo, 'switch', '-q', 'main');
      commitAdr('release-notes', 'Release notes come from commits');
      const resolver = fakeResolver(() => ({ kind: 'failed', reason: 'no session expected' }));

      const result = await merge({ resolver }, indexConfig);
      expect(result).toMatchObject({ merge: 'merge-commit', resolved: [] });
      expect(resolver.seen).toEqual([]);
      // The index did conflict: it was regenerated, staged and the merge concluded.
      expect(gitCalls).toContain(`add -- ${indexConfig.indexFile}`);
      expect(gitCalls).toContain('commit -q --no-edit');
      expect(parents('HEAD')).toHaveLength(2);
      expect(mergeInProgress()).toBe(false);
    });

    it('aborts a conflict without a resolver and leaves the checkout as it was', async () => {
      conflictingBranch();
      const before = head();
      const merging = merge();
      await expect(merging).rejects.toMatchObject({
        code: 'git-failed',
        summary: `Merging ${BRANCH} into main failed (aborted)`,
        details: [
          'conflicted: shared.txt',
          `merge it by hand (git merge ${BRANCH}), then run specrun close invoice-export again`,
        ],
      });
      expect(head()).toBe(before);
      expect(mergeInProgress()).toBe(false);
      expect(porcelain()).toBe('');
    });

    it('commits a resolved merge with its subject, body and trailers', async () => {
      const tip = conflictingBranch();
      const before = head();
      const resolver = fakeResolver(resolveShared);
      const config = ConfigSchema.parse({
        verify: [{ name: 'typecheck', command: 'true' }],
        commitTrailers: ['Specrun-Spec: invoice-export'],
      });

      const result = await merge({ resolver }, config);
      expect(resolver.seen).toEqual([expectedConflict()]);
      expect(result).toMatchObject({ merge: 'merge-commit', resolved: ['shared.txt'] });
      expect(result.verify?.ok).toBe(true);
      expect(steps.map((s) => s.step)).toEqual(['merge', 'resolve', 'verify', 'verify-step']);
      expect(steps[1]).toEqual({
        step: 'resolve',
        branch: BRANCH,
        into: 'main',
        conflicts: ['shared.txt'],
      });
      expect(git(repo, 'log', '-1', '--format=%B')).toBe(
        `Merge ${BRANCH} into main\n\nConflicts resolved by a specrun session: shared.txt\n\n` +
          'Specrun-Spec: invoice-export',
      );
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(readFileSync(join(repo, 'shared.txt'), 'utf8')).toBe('main\nbranch\n');
      expect(porcelain()).toBe('');
    });

    it('accepts the merge the resolver committed itself and amends what it left', async () => {
      const tip = conflictingBranch();
      const before = head();
      const resolver = fakeResolver((conflict) => {
        resolveShared(conflict);
        git(repo, 'add', 'shared.txt');
        git(repo, 'commit', '-q', '--no-edit');
        writeFileSync(join(repo, 'shared.txt'), 'main\nbranch\nreconciled\n');
        return { kind: 'resolved' };
      });

      const result = await merge({ resolver });
      expect(resolver.seen).toEqual([expectedConflict()]);
      expect(result).toMatchObject({ merge: 'merge-commit', resolved: ['shared.txt'] });
      expect(parents('HEAD')).toEqual([before, tip]);
      expect(git(repo, 'log', '-1', '--format=%s')).toBe(`Merge branch '${BRANCH}'`);
      expect(git(repo, 'show', 'HEAD:shared.txt')).toBe('main\nbranch\nreconciled');
      expect(gitCalls).toContain('commit -q --amend --no-edit');
      expect(porcelain()).toBe('');
    });

    describe('undoes the merge', () => {
      let before: string;
      beforeEach(() => {
        conflictingBranch();
        before = head();
      });

      const expectUndone = (): void => {
        expect(head()).toBe(before);
        expect(mergeInProgress()).toBe(false);
        expect(porcelain()).toBe('');
        expect(tags()).toBe('');
      };

      const expectNotResolved = async (resolver: Resolver, reason: string): Promise<void> => {
        await expect(merge({ resolver })).rejects.toMatchObject({
          code: 'git-failed',
          summary: `The conflicts merging ${BRANCH} into main were not resolved (aborted)`,
          details: [
            'conflicted: shared.txt',
            reason,
            `merge it by hand (git merge ${BRANCH}), then run specrun close invoice-export again`,
          ],
        });
      };

      it('when conflict markers are left', async () => {
        const resolver = fakeResolver(() => ({ kind: 'resolved' }));
        await expectNotResolved(resolver, 'conflict markers left in shared.txt');
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });

      it('when the resolver committed something other than the merge', async () => {
        const resolver = fakeResolver(() => {
          git(repo, 'merge', '--abort');
          commitFile('notes.md', 'resolved by hand\n', 'docs: notes');
          return { kind: 'resolved' };
        });
        await expectNotResolved(resolver, 'the merge is no longer in progress');
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });

      it('when the merge is gone', async () => {
        const resolver = fakeResolver(() => {
          git(repo, 'merge', '--abort');
          return { kind: 'resolved' };
        });
        await expectNotResolved(resolver, 'the merge is no longer in progress');
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });

      it('when the resolver failed', async () => {
        const resolver = fakeResolver((conflict) => {
          resolveShared(conflict);
          return { kind: 'failed', reason: 'verify stayed red after 3 fix rounds' };
        });
        await expectNotResolved(resolver, 'verify stayed red after 3 fix rounds');
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });

      it('and ends the merge when the resolver ended', async () => {
        const resolver = fakeResolver(() => ({ kind: 'ended', how: 'weekly' }));
        const result = await verifiedMerge(input({ resolver }), { config: green, run });
        expect(result).toEqual({ kind: 'ended', how: 'weekly' });
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });

      it('and rethrows when the resolver throws', async () => {
        const resolver = fakeResolver(() => {
          throw new Error('claude not found');
        });
        await expect(merge({ resolver })).rejects.toThrow('claude not found');
        expect(resolver.seen).toEqual([expectedConflict()]);
        expectUndone();
      });
    });
  });

  describe('spec tags (TGD-3)', () => {
    it('tags the merge commit of a verified merge', async () => {
      branchAhead();
      divergeMain();
      const result = await merge();
      expect(result.tags).toEqual([
        { tag: 'spec/invoice-export', commit: head(), movedFrom: null },
      ]);
      expect(git(repo, 'rev-parse', 'refs/tags/spec/invoice-export^{commit}')).toBe(head());
    });

    it('moves an existing tag that points elsewhere and reports its old commit', async () => {
      const old = head();
      git(repo, 'tag', 'spec/invoice-export', old);
      branchAhead();

      const result = await merge();
      expect(result.tags).toEqual([{ tag: 'spec/invoice-export', commit: head(), movedFrom: old }]);
      expect(git(repo, 'rev-parse', 'refs/tags/spec/invoice-export^{commit}')).toBe(head());
    });

    it('sets no tag with tagOnClose: false', async () => {
      branchAhead();
      const config = ConfigSchema.parse({
        verify: [{ name: 'typecheck', command: 'true' }],
        tagOnClose: false,
      });
      const result = await merge({}, config);
      expect(result).toMatchObject({ merge: 'merge-commit', tags: [] });
      expect(tags()).toBe('');
    });
  });
});
