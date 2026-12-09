import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
import { blockedTask, doneTask } from '../../../test/fixtures/taskEvents.js';
import { runCommand, type InteractiveRunner, type ProcessRunner } from '../../process/run.js';
import { verifyLockFile } from '../../verify/verifyLock.js';
import { progressLine, register } from './close.js';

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
      'merging specrun/demo into main: 1 commit(s), merge commit\narchiving demo …\n',
    );
    expect(out).toContain('Closed demo: merged specrun/demo into main (merge-commit, 1 commit(s))');
    expect(out).toContain('Archived demo → specrun/specs/archive/demo');
    expect(out).toContain('removed worktree .specrun/worktrees/demo and branch specrun/demo');
    expect(out).toContain('Nothing was pushed');
    const undo = 'undo the spec with: git revert -m 1 spec/demo';
    const lines = out.trimEnd().split('\n');
    expect(lines.at(-3)).toBe(`  tagged spec/demo — ${undo}`);
    expect(lines.at(-2)).toBe(
      'Move behaviour that still holds into the living docs — the archive is hidden from search (.ignore).',
    );
    expect(out.split(lines.at(-2) as string).length - 1).toBe(1);
  });

  it('prints the living-docs hint once for close --all with two specs', async () => {
    const hint = 'Move behaviour that still holds into the living docs';
    const sharedRun = eventLine({
      t: 'run.started',
      spec: 'demo',
      branch: 'specrun/all',
      base: 'HEAD',
      version: '0.0.0',
      options: { workspace: 'shared' },
    });
    git(repo, 'worktree', 'remove', '--force', join(repo, '.specrun', 'worktrees', 'demo'));
    git(repo, 'branch', '-D', 'specrun/demo');
    const shared = join(repo, '.specrun', 'worktrees', '.all');
    git(repo, 'worktree', 'add', '-q', '-b', 'specrun/all', shared);
    const specs = join(shared, 'specrun', 'specs');
    cpSync(join(specs, 'demo'), join(specs, 'billing'), { recursive: true });
    const done = doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1);
    writeFileSync(
      join(specs, 'billing', 'events.jsonl'),
      sharedRun.replace('"demo"', '"billing"') + done,
    );
    writeFileSync(join(specs, 'demo', 'events.jsonl'), sharedRun + done);
    writeFileSync(join(shared, 'feature.txt'), 'feature\n');
    git(shared, 'add', '-A');
    git(shared, 'commit', '-q', '-m', 'feat: both');
    const deps = captureDeps(repo);
    const program = new Command('specrun');
    register(program, deps, { run, isAlive: () => false });
    await program.parseAsync(['node', 'specrun', 'close', '--all']);

    const lines = deps.out.join('').trimEnd().split('\n');
    expect(lines.filter((line) => line.startsWith(hint))).toHaveLength(1);
    expect(lines.at(-2)).toMatch(/^Move behaviour/);
    expect(lines.at(-1)).toMatch(/^Nothing was pushed/);
  });

  it('reports a moved tag with the commit it was at', async () => {
    const old = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'tag', 'spec/demo');
    const deps = captureDeps(repo);
    const program = new Command('specrun');
    register(program, deps, { run, isAlive: () => false });
    await program.parseAsync(['node', 'specrun', 'close', 'demo']);

    expect(deps.out.join('')).toContain(
      `  moved tag spec/demo from ${old.slice(0, 7)} — undo the spec with: git revert -m 1 spec/demo`,
    );
  });

  it('aborts the wait for the verify lock on an interrupt and unregisters the handlers', async () => {
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');
    const deps = captureDeps(repo);
    const lockFile = verifyLockFile(deps.homedir());
    mkdirSync(dirname(lockFile), { recursive: true });
    // The parent process is alive for as long as this test runs.
    writeFileSync(lockFile, `${process.ppid}\n`);
    const head = git(repo, 'rev-parse', 'HEAD');
    let unregistered = false;
    const program = new Command('specrun');
    register(program, deps, {
      run,
      isAlive: () => false,
      onSignal: (handlers) => {
        setTimeout(handlers.interrupt, 50);
        return () => void (unregistered = true);
      },
    });

    await expect(program.parseAsync(['node', 'specrun', 'close', 'demo'])).rejects.toThrow(
      'verify wait interrupted — nothing merged',
    );
    expect(unregistered).toBe(true);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
  });

  describe('with work left', () => {
    const worktree = (): string => join(repo, '.specrun', 'worktrees', 'demo');
    const eventsFile = (): string => join(worktree(), 'specrun', 'specs', 'demo', 'events.jsonl');
    const commitEvents = (events: string): void => {
      writeFileSync(eventsFile(), events);
      git(worktree(), 'add', '-A');
      git(worktree(), 'commit', '-q', '-m', 'run log');
    };
    const completed = eventLine({
      t: 'task.completed',
      task: 'D-2',
      sessionId: null,
      payload: {
        summary: 'Added the order export',
        commitMessage: 'feat: order export',
        notes: [],
        deviations: [{ kind: 'scope', what: 'added a CSV header', why: 'importers need it' }],
      },
    });

    async function closeOnTerminal(
      answers: string[],
      args: string[] = [],
    ): Promise<{
      out: string;
      prompts: string[];
      runs: unknown[];
      launches: number;
      exit: number[];
    }> {
      const scripted = createScriptedPrompter(answers);
      let launches = 0;
      const claudeCode = {
        launch: () => {
          launches += 1;
          return Promise.resolve({ code: 0, error: null });
        },
      };
      const deps = {
        ...captureDeps(repo),
        interactive: true,
        prompter: () => scripted.prompter,
        claudeCode,
      };
      const runs: unknown[] = [];
      const exit: number[] = [];
      const program = new Command('specrun');
      register(program, deps, {
        run,
        isAlive: () => false,
        setExitCode: (code) => void exit.push(code),
        runTasks: (spec, options) => {
          runs.push([spec, options]);
          commitEvents(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1, completed));
          return Promise.resolve(true);
        },
      });
      await program.parseAsync(['node', 'specrun', 'close', 'demo', ...args]);
      return { out: deps.out.join(''), prompts: scripted.prompts, runs, launches, exit };
    }

    it('offers the run, then the review of its deviations, then closes', async () => {
      commitEvents(doneTask('D-1', 5, 0.1));
      const { out, prompts, runs, launches, exit } = await closeOnTerminal(['', '', '', '']);

      expect(out).toContain('demo is not ready to close: 1 unfinished task\n');
      expect(prompts).toEqual([
        'Run the 1 unfinished task? [Y/n] ',
        'Run specrun review? (1 deviation) [Y/n] ',
        'Mark the 1 deviation(s) as reviewed? [Y/n] ',
        'Commit the review changes in .specrun/worktrees/demo? [Y/n] ',
      ]);
      expect(runs).toEqual([['demo', { retryBlocked: false }]]);
      expect(launches).toBe(1);
      expect(out).toContain('Closed demo: merged specrun/demo into main');
      expect(exit).toEqual([]);
    });

    it('retries blocked tasks when nothing else is left to run', async () => {
      commitEvents(doneTask('D-1', 5, 0.1) + blockedTask('D-2'));
      const { prompts, runs, out } = await closeOnTerminal(['', 'n']);
      expect(prompts[0]).toBe('Retry the 1 blocked task? [Y/n] ');
      expect(runs).toEqual([['demo', { retryBlocked: true }]]);
      expect(out).toContain('Not closing demo: 1 unreviewed deviation — specrun review demo\n');
    });

    it('does not close when the offer is declined', async () => {
      commitEvents(doneTask('D-1', 5, 0.1));
      const { out, exit } = await closeOnTerminal(['n']);
      expect(out).toContain('Not closing demo: 1 unfinished task — specrun run demo\n');
      expect(out).not.toContain('Closed demo');
      expect(exit).toEqual([1]);
    });

    it('refuses a dirty checkout before offering anything', async () => {
      commitEvents(doneTask('D-1', 5, 0.1));
      writeFileSync(join(repo, 'notes.txt'), 'draft\n');
      await expect(closeOnTerminal([])).rejects.toThrow('has changes');
    });

    it('closes with --force, warning about the findings', async () => {
      commitEvents(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1, completed));
      const { out, prompts } = await closeOnTerminal([], ['--force']);
      expect(prompts).toEqual([]);
      expect(out).toContain('warning: closing with 1 deviation unreviewed\nClosed demo');
    });

    it('refuses without a terminal', async () => {
      commitEvents(doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1, completed));
      const program = new Command('specrun');
      register(program, captureDeps(repo), { run, isAlive: () => false });
      await expect(program.parseAsync(['node', 'specrun', 'close', 'demo'])).rejects.toMatchObject({
        summary: 'Cannot close demo: 1 unreviewed deviation',
      });
    });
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

    it('starts Claude Code on the conflict, then commits the merge it staged and archives', async () => {
      const launches: { args: readonly string[]; cwd: string | undefined; marked: boolean }[] = [];
      const launch: InteractiveRunner = (_cmd, args, opts) => {
        const marked = readFileSync(join(repo, 'shared.txt'), 'utf8').includes('<<<<<<<');
        launches.push({ args, cwd: opts.cwd, marked });
        writeFileSync(join(repo, 'shared.txt'), 'main\nbranch\n');
        git(repo, 'add', 'shared.txt');
        return Promise.resolve({ code: 0, error: null });
      };
      const deps = { ...captureDeps(repo), interactive: true, claudeCode: { launch } };
      const program = new Command('specrun');
      register(program, deps, { run, isAlive: () => false });
      await program.parseAsync(['node', 'specrun', 'close', 'demo']);

      // The conflict did happen: the session saw the markers in the merge in progress.
      expect(launches).toHaveLength(1);
      expect(launches[0]).toMatchObject({ cwd: repo, marked: true });
      expect(launches[0]?.args[0]).toContain('conflicts in: shared.txt');
      expect(launches[0]?.args[0]).toContain('Do not commit');
      const mergeCommit = 'HEAD~1';
      expect(git(repo, 'log', '-1', '--format=%s', mergeCommit)).toBe(
        'Merge specrun/demo into main',
      );
      expect(git(repo, 'log', '-1', '--format=%b', mergeCommit)).toContain(
        'Conflicts resolved by a Claude Code session: shared.txt',
      );
      expect(git(repo, 'rev-list', '--parents', '-n', '1', mergeCommit).split(' ')).toHaveLength(3);
      expect(git(repo, 'log', '-1', '--format=%s')).toBe('docs(demo): archive spec');
      const out = deps.out.join('');
      expect(out).toContain(
        'conflicts in shared.txt — starting Claude Code to resolve them ' +
          '(exit it when the conflicts are resolved; specrun commits the merge)',
      );
      expect(out).toContain(
        'Closed demo: merged specrun/demo into main (merge-commit, 2 commit(s), ' +
          'conflicts resolved in shared.txt)',
      );
    });

    it('aborts the merge without a terminal', async () => {
      const deps = captureDeps(repo);
      const program = new Command('specrun');
      register(program, deps, { run, isAlive: () => false });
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
      const cwds: (string | undefined)[] = [];
      const launch: InteractiveRunner = (_cmd, _args, opts) => {
        cwds.push(opts.cwd);
        return Promise.resolve({ code: 0, error: null });
      };
      const deps = {
        ...captureDeps(repo),
        interactive: true,
        prompter: () => scripted.prompter,
        claudeCode: { launch },
      };
      const program = new Command('specrun');
      register(program, deps, { run, isAlive: () => false });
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

describe('progressLine', () => {
  it('names the wait for another verify without a task (CTD-10)', () => {
    expect(progressLine({ step: 'verify-wait', pid: 51234 })).toBe(
      'verify waits for another specrun verify (pid 51234) …',
    );
    expect(
      progressLine({ step: 'verify-unlocked', message: 'waited 60 minutes for the verify lock' }),
    ).toBe('warning: waited 60 minutes for the verify lock');
  });
});
