import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { improveFinishedFields, improvementFinding } from '../../test/fixtures/improve.js';
import { eventLine, makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { createVerifyLock, verifyLockFile } from '../verify/verifyLock.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { closeSpec, type CloseOptions, type CloseResult, type CloseStep } from './closeSpec.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

let repo: string;
let worktree: string;

beforeEach(() => {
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
    },
  );
  return { result, steps };
}

const indexConfig = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });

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
    ).rejects.toMatchObject({
      code: 'spec-invalid',
      summary: 'Verify failed after merging specrun/demo into main',
      details: expect.arrayContaining([
        'the merge is kept and nothing is archived — fix and commit, then run specrun close demo again',
      ]) as unknown,
    });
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
