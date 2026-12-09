import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { writeArchivedHistory } from '../../../test/fixtures/archive.js';
import { captureDeps, makeTempRepo, writeDemoSpec } from '../../../test/fixtures/specRepo.js';
import { doneTask } from '../../../test/fixtures/taskEvents.js';
import { shelveSpec } from '../../archive/shelveSpec.js';
import { ConfigSchema } from '../../config/configSchema.js';
import { runCommand, type ProcessRunner } from '../../process/run.js';
import { verifyLockFile } from '../../verify/verifyLock.js';
import { register } from './unshelve.js';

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
let remote: string;
beforeEach(async () => {
  repo = makeTempRepo();
  rmSync(join(repo, '.git'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeDemoSpec(repo);
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'spec');
  remote = mkdtempSync(join(tmpdir(), 'specrun-remote-'));
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', remote);
  const worktree = join(repo, '.specrun', 'worktrees', 'demo');
  git(repo, 'worktree', 'add', '-q', '-b', 'specrun/demo', worktree);
  writeFileSync(
    join(worktree, 'specrun', 'specs', 'demo', 'events.jsonl'),
    doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1),
  );
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-q', '-m', 'feat: demo');
  await shelveSpec(
    { spec: 'demo', reason: 'not now', remote: 'origin' },
    {
      repoRoot: repo,
      config: ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] }),
      run,
      now: () => new Date('2026-11-16T10:00:00.000Z'),
      isAlive: () => false,
    },
  );
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

async function unshelve(
  args: string[],
  answers: string[],
): Promise<{ out: string; prompts: string[]; launches: number }> {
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
  const program = new Command('specrun');
  register(program, deps, { run, isAlive: () => false });
  await program.parseAsync(['node', 'specrun', 'unshelve', 'demo', ...args]);
  return { out: deps.out.join(''), prompts: scripted.prompts, launches };
}

describe('specrun unshelve', () => {
  it('reports the spec tag after a merge', async () => {
    const tag = '  tagged spec/demo — undo the spec with: git revert -m 1 spec/demo';
    const { out } = await unshelve([], []);
    expect(out).toContain(tag);
    expect(out).toContain(
      `${tag}\nMove behaviour that still holds into the living docs — the archive is hidden from search (.ignore).\n`,
    );
  });

  it('reports no spec tag after --no-merge', async () => {
    expect((await unshelve(['--no-merge'], [])).out).not.toContain('tagged spec/demo');
  });

  it('aborts the wait for the verify lock on an interrupt and unregisters the handlers', async () => {
    writeFileSync(join(repo, 'other.txt'), 'meanwhile\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'meanwhile');
    const deps = captureDeps(repo);
    const lockFile = verifyLockFile(deps.homedir());
    mkdirSync(dirname(lockFile), { recursive: true });
    writeFileSync(lockFile, `${process.ppid}\n`);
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

    await expect(program.parseAsync(['node', 'specrun', 'unshelve', 'demo'])).rejects.toThrow(
      'verify wait interrupted — nothing merged',
    );
    expect(unregistered).toBe(true);
  });

  it('does not offer an improve session after --no-merge', async () => {
    // Nine merged specs plus the shelved one: merging it would be the tenth.
    for (let i = 0; i < 9; i++) {
      writeArchivedHistory(repo, `${100 + i}-invoice-export`, [], undefined, undefined);
    }
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'archives');
    const { out, prompts, launches } = await unshelve(['--no-merge'], []);

    expect(out).toContain('Finish it with specrun run demo');
    expect(prompts).toEqual([]);
    expect(launches).toBe(0);
  });

  it('offers it after a merge that crosses a multiple', async () => {
    for (let i = 0; i < 9; i++) {
      writeArchivedHistory(repo, `${100 + i}-invoice-export`, [], undefined, undefined);
    }
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'archives');

    const { out, prompts } = await unshelve([], ['n']);

    expect(out).toContain('10 specs merged.');
    expect(prompts).toHaveLength(1);
  });
});
