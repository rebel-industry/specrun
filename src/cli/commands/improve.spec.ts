import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDeps, makeTempRepo } from '../../../test/fixtures/specRepo.js';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { writeArchivedHistory } from '../../../test/fixtures/archive.js';
import type { UsageSnapshot } from '../../limits/usage.js';
import type { InteractiveResult } from '../../process/run.js';
import { register } from './improve.js';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8' }).trim();

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  rmSync(join(dir, '.git'), { recursive: true });
  git('init', '-q', '-b', 'main');
  const home = join(dir, '.test-home', '.specrun');
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      accounts: [
        { name: 'lorem', token: { env: 'LOREM_TOKEN' } },
        { name: 'ipsum', token: { env: 'IPSUM_TOKEN' } },
      ],
    }),
  );
  writeFileSync(join(dir, 'specrun.config.json'), JSON.stringify(config({ improveEvery: 2 })));
  // The account probe caches usage in the fake home; in real use that is outside the repo.
  writeFileSync(join(dir, '.gitignore'), '.test-home\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A merged spec: planned in its own commit, archived at `archivedAt`. */
function mergeSpec(name: string, archivedAt: string, projects?: string[]): string {
  const specDir = join(dir, 'specrun', 'specs', name);
  mkdirSync(specDir, { recursive: true });
  writeFileSync(join(specDir, 'tasks.yaml'), 'title: x\n');
  git('add', '-A');
  git('commit', '-q', '-m', `plan ${name}`);
  const sha = git('rev-parse', '--short=7', 'HEAD');
  writeArchivedHistory(dir, name, [], undefined, projects, archivedAt);
  git('add', '-A');
  git('commit', '-q', '-m', `archive ${name}`);
  return sha;
}

const NOW = new Date('2026-01-01T10:00:00.000Z');
const usage: UsageSnapshot = {
  session: { leftPercent: 80, resetsAt: new Date(NOW.getTime() + 80 * 60_000) },
  weekly: { leftPercent: 60, resetsAt: new Date(NOW.getTime() + 2 * 86_400_000) },
  source: 'probe',
  at: NOW,
  rejected: false,
};
const TOKEN_ENV = { LOREM_TOKEN: 'lorem-token', IPSUM_TOKEN: 'ipsum-token' };

interface Launch {
  cmd: string;
  args: readonly string[];
  cwd: string;
  env: unknown;
}

async function improve(
  args: string[],
  {
    interactive = true,
    result = { code: 0, error: null } as InteractiveResult,
    answers = [] as string[],
    env = TOKEN_ENV as Record<string, string>,
    onLaunch = () => {},
  } = {},
): Promise<{ launches: Launch[]; exit: number[]; out: string; prompts: string[] }> {
  const scripted = createScriptedPrompter(answers);
  const deps = { ...captureDeps(dir), interactive, env, prompter: () => scripted.prompter };
  const launches: Launch[] = [];
  const exit: number[] = [];
  const program = new Command('specrun');
  register(program, deps, {
    launch: (cmd, launchArgs, opts) => {
      launches.push({ cmd, args: launchArgs, cwd: opts.cwd, env: opts.env });
      onLaunch();
      return Promise.resolve(result);
    },
    setExitCode: (code) => void exit.push(code),
    accounts: {
      probe: () => Promise.resolve(usage),
    },
  });
  await program.parseAsync(['node', 'specrun', 'improve', ...args]);
  return { launches, exit, out: deps.out.join(''), prompts: scripted.prompts };
}

describe('specrun improve', () => {
  it('starts Claude in the repo root with the message of the last specs', async () => {
    const first = mergeSpec('009-invoice-export', '2026-01-01T09:00:00.000Z');
    mergeSpec('010-team-calendar', '2026-01-02T09:00:00.000Z', ['web']);
    mergeSpec('008-old', '2025-12-01T09:00:00.000Z');

    const { launches, out, exit } = await improve([], { result: { code: 4, error: null } });

    expect(launches).toHaveLength(1);
    expect(launches[0]?.cmd).toBe('claude');
    expect(launches[0]?.cwd).toBe(dir);
    const message = launches[0]?.args.join('\n') ?? '';
    expect(launches[0]?.args).toHaveLength(1);
    expect(message).toContain('look first at the code the last 2 merged specs changed');
    expect(message).toContain('- 010-team-calendar — 010-team-calendar [web]');
    expect(message).toContain('- 009-invoice-export — 009-invoice-export');
    expect(message).not.toContain('008-old');
    expect(message).toContain(`git log --oneline --stat ${first}..HEAD`);
    expect(out).toContain('Improving the architecture with Claude — focus: last 2 merged specs');
    expect(exit).toEqual([4]);
  });

  it('takes --last over improveEvery, and 10 when improveEvery is null', async () => {
    mergeSpec('001-a', '2026-01-01T09:00:00.000Z');
    mergeSpec('002-b', '2026-01-02T09:00:00.000Z');
    mergeSpec('003-c', '2026-01-03T09:00:00.000Z');
    const one = await improve(['--last', '1', '--print']);
    expect(one.out).toContain('003-c');
    expect(one.out).not.toContain('002-b');

    writeFileSync(join(dir, 'specrun.config.json'), JSON.stringify(config({ improveEvery: null })));
    const all = await improve(['--print']);
    expect(all.out).toContain('last 3 merged specs');
  });

  it('counts the specs found when there are fewer than --last', async () => {
    mergeSpec('001-a', '2026-01-01T09:00:00.000Z');
    const { out } = await improve(['--last', '5']);
    expect(out).toContain('focus: last 1 merged specs');
  });

  it('sends the command alone without merged specs', async () => {
    const { launches, out } = await improve([]);
    expect(launches[0]?.args).toEqual(['/specrun:improve-codebase-architecture']);
    expect(out).toBe('Improving the architecture with Claude\n');
  });

  it('rejects a --last that is not a positive integer', async () => {
    for (const bad of ['0', '-2', '1.5', 'abc']) {
      await expect(improve(['--last', bad])).rejects.toMatchObject({ code: 'spec-invalid' });
    }
  });

  it('prints the message with --print without a terminal or a token', async () => {
    mergeSpec('001-a', '2026-01-01T09:00:00.000Z');
    const { launches, out, exit } = await improve(['--print'], {
      interactive: false,
      env: {},
    });
    expect(launches).toEqual([]);
    expect(out).toContain('/specrun:improve-codebase-architecture Focus hint');
    expect(exit).toEqual([]);
  });

  it('needs a terminal otherwise', async () => {
    await expect(improve([], { interactive: false })).rejects.toMatchObject({
      code: 'terminal-required',
    });
  });

  it('fails when claude is missing', async () => {
    await expect(
      improve([], { result: { code: 1, error: 'spawn claude ENOENT' } }),
    ).rejects.toMatchObject({ code: 'claude-missing' });
  });

  it('starts Claude on the account of --account', async () => {
    const { launches } = await improve(['--account', 'ipsum']);
    const env = launches[0]?.env as Record<string, string>;
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('ipsum-token');
  });

  describe('changes of the session', () => {
    const writeChange = (): void => writeFileSync(join(dir, 'CONTEXT.md'), '# Glossary\n');

    it('commits them with trailers when the user agrees', async () => {
      writeFileSync(
        join(dir, 'specrun.config.json'),
        JSON.stringify(config({ commitTrailers: ['Co-Authored-By: Dev <dev@example.com>'] })),
      );
      git('commit', '-q', '-am', 'trailers');
      const { out, prompts } = await improve([], { answers: ['y'], onLaunch: writeChange });
      expect(prompts).toEqual(['Commit the improve changes? [Y/n] ']);
      const sha = git('rev-parse', '--short=7', 'HEAD');
      expect(out).toContain(`✔ Committed docs: improve session (commit ${sha})`);
      expect(git('log', '-1', '--format=%B')).toContain('Co-Authored-By: Dev');
      expect(git('status', '--porcelain')).toBe('');
    });

    it('prints the hint when the user declines, also after a failing exit', async () => {
      const { out, exit } = await improve([], {
        answers: ['n'],
        onLaunch: writeChange,
        result: { code: 2, error: null },
      });
      expect(out).toContain(
        'Uncommitted changes left — specrun close refuses until they are committed or stashed.',
      );
      expect(git('status', '--porcelain')).toContain('CONTEXT.md');
      expect(exit).toEqual([2]);
    });

    it('does not ask without changes, or when the checkout was dirty before', async () => {
      const clean = await improve([]);
      expect(clean.prompts).toEqual([]);

      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      const dirty = await improve([], { onLaunch: writeChange });
      expect(dirty.prompts).toEqual([]);
    });
  });
});

function config(extra: Record<string, unknown>): Record<string, unknown> {
  return { verify: [{ name: 'ok', command: 'true' }], ...extra };
}
