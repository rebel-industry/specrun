import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { writeArchivedHistory } from '../../../test/fixtures/archive.js';
import {
  captureDeps,
  eventLine,
  makeTempRepo,
  writeDemoSpec,
} from '../../../test/fixtures/specRepo.js';
import { doneTask } from '../../../test/fixtures/taskEvents.js';
import { runCommand, type InteractiveRunner, type ProcessRunner } from '../../process/run.js';
import { register } from './close.js';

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
beforeEach(() => {
  repo = makeTempRepo();
  rmSync(join(repo, '.git'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeDemoSpec(repo);
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'spec');
  const worktree = join(repo, '.specrun', 'worktrees', 'demo');
  git(repo, 'worktree', 'add', '-q', '-b', 'specrun/demo', worktree);
  writeFileSync(
    join(worktree, 'specrun', 'specs', 'demo', 'events.jsonl'),
    doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1),
  );
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-q', '-m', 'feat: demo');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('specrun close', () => {
  it('reports the merge and the archive', async () => {
    const deps = captureDeps(repo);
    const program = new Command('specrun');
    register(program, deps, { run, isAlive: () => false });
    await program.parseAsync(['node', 'specrun', 'close', 'demo']);

    const out = deps.out.join('');
    expect(out).toContain(
      'merging specrun/demo into main: 1 commit(s), fast-forward\narchiving demo …\n',
    );
    expect(out).toContain('Closed demo: merged specrun/demo into main (fast-forward, 1 commit(s))');
    expect(out).toContain('Archived demo → specrun/specs/archive/demo');
    expect(out).toContain('removed worktree .specrun/worktrees/demo and branch specrun/demo');
    expect(out).toContain('Nothing was pushed');
  });

  describe('on a conflicting merge', () => {
    beforeEach(() => {
      const worktree = join(repo, '.specrun', 'worktrees', 'demo');
      writeFileSync(join(worktree, 'shared.txt'), 'branch\n');
      git(worktree, 'add', '-A');
      git(worktree, 'commit', '-q', '-m', 'feat: shared on the branch');
      writeFileSync(join(repo, 'shared.txt'), 'main\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'feat: shared on main');
    });

    it('starts Claude Code on the conflict in a terminal and closes after its commit', async () => {
      const deps = { ...captureDeps(repo), interactive: true };
      const launches: { args: readonly string[]; cwd: string | undefined }[] = [];
      const launch: InteractiveRunner = (_cmd, args, opts) => {
        launches.push({ args, cwd: opts.cwd });
        writeFileSync(join(repo, 'shared.txt'), 'main\nbranch\n');
        git(repo, 'add', 'shared.txt');
        git(repo, 'commit', '-q', '--no-edit');
        return Promise.resolve({ code: 0, error: null });
      };
      const program = new Command('specrun');
      register(program, deps, { run, isAlive: () => false, launch });
      await program.parseAsync(['node', 'specrun', 'close', 'demo']);

      expect(launches).toHaveLength(1);
      expect(launches[0]?.cwd).toBe(repo);
      expect(launches[0]?.args[0]).toContain('conflicts in: shared.txt');
      const out = deps.out.join('');
      expect(out).toContain('conflicts in shared.txt — starting Claude Code to resolve them');
      expect(out).toContain(
        'Closed demo: merged specrun/demo into main (merge-commit, 2 commit(s), ' +
          'conflicts resolved in shared.txt)',
      );
    });

    it('aborts the merge without a terminal', async () => {
      const deps = captureDeps(repo);
      const program = new Command('specrun');
      register(program, deps, {
        run,
        isAlive: () => false,
        launch: () => Promise.reject(new Error('not expected')),
      });
      await expect(program.parseAsync(['node', 'specrun', 'close', 'demo'])).rejects.toThrow(
        'Merging specrun/demo into main failed (aborted)',
      );
    });
  });

  describe('offering an improve session', () => {
    function archiveMerged(count: number): void {
      for (let i = 0; i < count; i++) {
        const day = String(i + 1).padStart(2, '0');
        writeArchivedHistory(
          repo,
          `${100 + i}-invoice-export`,
          [],
          undefined,
          undefined,
          `2025-12-${day}T09:00:00.000Z`,
        );
      }
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'archives');
    }

    async function closeWith(
      args: string[],
      answers: string[],
    ): Promise<{ out: string; prompts: string[]; cwds: (string | undefined)[] }> {
      const scripted = createScriptedPrompter(answers);
      const deps = { ...captureDeps(repo), interactive: true, prompter: () => scripted.prompter };
      const cwds: (string | undefined)[] = [];
      const launch: InteractiveRunner = (_cmd, _args, opts) => {
        cwds.push(opts.cwd);
        return Promise.resolve({ code: 0, error: null });
      };
      const program = new Command('specrun');
      register(program, deps, { run, isAlive: () => false, launch });
      await program.parseAsync(['node', 'specrun', 'close', ...args]);
      return { out: deps.out.join(''), prompts: scripted.prompts, cwds };
    }

    it('asks after the report of the tenth merged spec and starts Claude in the repo root', async () => {
      archiveMerged(9);
      writeFileSync(join(repo, '.gitignore'), '.specrun/\n.test-home\n');
      git(repo, 'commit', '-qam', 'ignore');

      const { out, prompts, cwds } = await closeWith(['demo'], ['']);

      expect(out.indexOf('Nothing was pushed')).toBeLessThan(out.indexOf('10 specs merged.'));
      expect(prompts).toEqual(['Run specrun improve focused on the last 10? [Y/n] ']);
      expect(cwds).toEqual([repo]);
    });

    it('does not ask on the ninth merged spec', async () => {
      archiveMerged(8);
      const { prompts, cwds } = await closeWith(['demo'], []);
      expect(prompts).toEqual([]);
      expect(cwds).toEqual([]);
    });

    it('asks once when close --all goes from 9 to 11', async () => {
      archiveMerged(9);
      const shared = join(repo, '.specrun', 'worktrees', '.all');
      git(repo, 'worktree', 'remove', '--force', join(repo, '.specrun', 'worktrees', 'demo'));
      git(repo, 'branch', '-D', 'specrun/demo');
      git(repo, 'worktree', 'add', '-q', '-b', 'specrun/all', shared);
      const runStarted = eventLine({
        t: 'run.started',
        spec: 'demo',
        branch: 'specrun/all',
        base: 'HEAD',
        version: '0.0.0',
        options: { workspace: 'shared' },
      });
      const specs = join(shared, 'specrun', 'specs');
      cpSync(join(specs, 'demo'), join(specs, 'demo-two'), { recursive: true });
      for (const name of ['demo', 'demo-two']) {
        writeFileSync(
          join(specs, name, 'events.jsonl'),
          runStarted + doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1),
        );
      }
      git(shared, 'add', '-A');
      git(shared, 'commit', '-q', '-m', 'feat: both');

      const { out, prompts } = await closeWith(['--all'], ['n']);

      expect(out).toContain('Closed 2 spec(s)');
      expect(prompts).toHaveLength(1);
      expect(out).toContain('11 specs merged.');
      expect(out).toContain('Later: specrun improve');
    });
  });
});
