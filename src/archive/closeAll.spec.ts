import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { eventLine, makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { ConfigSchema } from '../config/configSchema.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { closeAll, remainingBeforeCloseAll } from './closeAll.js';
import { closeSpec } from './closeSpec.js';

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

const sharedRun = eventLine({
  t: 'run.started',
  spec: 'demo',
  branch: 'specrun/all',
  base: 'HEAD',
  version: '0.0.0',
  options: { workspace: 'shared' },
});

let repo: string;
let shared: string;

beforeEach(() => {
  repo = makeTempRepo();
  rmSync(join(repo, '.git'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeDemoSpec(repo);
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'spec');
  shared = join(repo, '.specrun', 'worktrees', '.all');
  git(repo, 'worktree', 'add', '-q', '-b', 'specrun/all', shared);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function ranShared(events: string): void {
  writeFileSync(join(shared, 'specrun', 'specs', 'demo', 'events.jsonl'), sharedRun + events);
  writeFileSync(join(shared, 'feature.txt'), 'feature\n');
  git(shared, 'add', '-A');
  git(shared, 'commit', '-q', '-m', 'feat: demo (D-1)');
}

const deps = {
  config: ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] }),
  run,
  now: () => new Date('2026-11-13T10:00:00.000Z'),
  isAlive: () => false,
};

describe('closeAll', () => {
  it('merges the shared branch, archives its specs, removes the worktree and branch', async () => {
    ranShared(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1));
    const result = await closeAll({ force: false }, { ...deps, repoRoot: repo });

    expect(result).toMatchObject({
      branch: 'specrun/all',
      into: 'main',
      merge: 'merge-commit',
      removedWorktree: '.specrun/worktrees/.all',
    });
    expect(result.archived.map((a) => a.spec)).toEqual(['demo']);
    expect(existsSync(join(repo, 'specrun', 'specs', 'archive', 'demo', 'README.md'))).toBe(true);
    expect(existsSync(join(repo, 'feature.txt'))).toBe(true);
    expect(existsSync(shared)).toBe(false);
    expect(git(repo, 'branch', '--list')).not.toContain('specrun/all');
  });

  it('tags every member on the one merge commit', async () => {
    const specs = join(shared, 'specrun', 'specs');
    cpSync(join(specs, 'demo'), join(specs, 'billing'), { recursive: true });
    writeFileSync(
      join(specs, 'billing', 'events.jsonl'),
      sharedRun.replace('"demo"', '"billing"') + doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1),
    );
    ranShared(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1));

    const result = await closeAll({ force: false }, { ...deps, repoRoot: repo });
    const mergeCommit = git(repo, 'log', '--first-parent', '--merges', '-1', '--format=%H');
    expect(result.archived.map((a) => a.spec).sort()).toEqual(['billing', 'demo']);
    expect(result.tags.map((t) => t.tag).sort()).toEqual(['spec/billing', 'spec/demo']);
    expect(result.tags.every((t) => t.commit === mergeCommit && t.movedFrom === null)).toBe(true);
    expect(git(repo, 'rev-parse', 'refs/tags/spec/demo^{commit}')).toBe(mergeCommit);
    expect(git(repo, 'rev-parse', 'refs/tags/spec/billing^{commit}')).toBe(mergeCommit);
  });

  it('refuses while a run holds the lock', async () => {
    mkdirSync(join(repo, '.specrun', 'locks'), { recursive: true });
    writeFileSync(join(repo, '.specrun', 'locks', '.all.lock'), '4242');
    await expect(
      closeAll({ force: false }, { ...deps, repoRoot: repo, isAlive: () => true }),
    ).rejects.toMatchObject({
      code: 'locked',
      details: ['let it finish or stop it before closing'],
    });
  });

  it('refuses unfinished specs before merging', async () => {
    ranShared(doneTask('D-1', 5, 0.1));
    await expect(closeAll({ force: false }, { ...deps, repoRoot: repo })).rejects.toMatchObject({
      code: 'spec-invalid',
      details: ['demo: D-2 (todo)', expect.stringContaining('--force')],
    });
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);
  });

  it('refuses unreviewed deviations of a member, and reports what is left', async () => {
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
    ranShared(doneTask('D-1', 5, 0.1, completed) + doneTask('D-2', 5, 0.1));
    const all = { ...deps, repoRoot: repo };

    expect(await remainingBeforeCloseAll(all)).toMatchObject([{ spec: 'demo', deviations: 1 }]);
    await expect(closeAll({ force: false }, all)).rejects.toMatchObject({
      summary: 'Cannot close demo: 1 unreviewed deviation',
    });
    expect((await closeAll({ force: true }, all)).unreviewed.deviations).toBe(1);
  });

  it('refuses a proposed ADR of a member spec before merging, unless forced', async () => {
    ranShared(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1));
    writeAdrOfSpecs(shared, deps.config, 'quest-state-machine', 'proposed', ['demo']);
    writeAdrOfSpecs(shared, deps.config, 'loot-tables', 'accepted', ['demo']);
    git(shared, 'add', '-A');
    git(shared, 'commit', '-q', '-m', 'docs: adrs');

    await expect(closeAll({ force: false }, { ...deps, repoRoot: repo })).rejects.toMatchObject({
      summary: 'Cannot close demo: 1 ADR still proposed (quest-state-machine).',
      details: ['Run `specrun review demo` first, or close with --force.'],
    });
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);

    const result = await closeAll({ force: true }, { ...deps, repoRoot: repo });
    expect(result.proposedAdrs).toEqual(['quest-state-machine']);
    expect(existsSync(join(repo, 'feature.txt'))).toBe(true);
  });

  it('refuses when no spec ran on the shared branch', async () => {
    await expect(closeAll({ force: false }, { ...deps, repoRoot: repo })).rejects.toMatchObject({
      code: 'spec-missing',
    });
  });
});

describe('closeSpec on a spec of run --all', () => {
  it('refuses with a hint to close them together', async () => {
    ranShared(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1));
    await expect(
      closeSpec({ spec: 'demo', force: false }, { ...deps, repoRoot: repo }),
    ).rejects.toMatchObject({
      code: 'spec-invalid',
      details: ['close them together with specrun close --all'],
    });
  });
});
