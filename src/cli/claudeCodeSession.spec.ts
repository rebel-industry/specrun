import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDeps, makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import type { UsageSnapshot } from '../limits/usage.js';
import type { InteractiveResult } from '../process/run.js';
import { openClaudeCode } from './claudeCodeSession.js';
import type { CliDeps } from './cliDeps.js';

const NOW = new Date('2026-01-01T10:00:00.000Z');
const usage = (session: number, weekly: number): UsageSnapshot => ({
  session: { leftPercent: session, resetsAt: new Date(NOW.getTime() + 80 * 60_000) },
  weekly: { leftPercent: weekly, resetsAt: new Date(NOW.getTime() + 2 * 86_400_000) },
  source: 'probe',
  at: NOW,
  rejected: false,
});

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
const TOKEN_ENV = { LOREM_TOKEN: 'lorem-token', IPSUM_TOKEN: 'ipsum-token' };
const TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function writeAccounts(): void {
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
}

interface Launch {
  cmd: string;
  args: readonly string[];
  cwd: string | undefined;
  env: Record<string, string | undefined> | undefined;
}

function harness(
  options: {
    interactive?: boolean;
    result?: InteractiveResult;
    env?: Record<string, string>;
    probes?: Record<string, UsageSnapshot>;
  } = {},
): { deps: CliDeps & { out: string[]; err: string[] }; launches: Launch[] } {
  const { interactive = true, result = { code: 0, error: null }, env = {}, probes = {} } = options;
  const launches: Launch[] = [];
  const deps = {
    ...captureDeps(dir),
    interactive,
    env,
    claudeCode: {
      launch: (
        cmd: string,
        args: readonly string[],
        opts: { cwd?: string; env?: Record<string, string | undefined> },
      ) => {
        launches.push({ cmd, args, cwd: opts.cwd, env: opts.env });
        return Promise.resolve(result);
      },
      accounts: {
        probe: ({ env: probeEnv }: { env: Record<string, string | undefined> | null }) => {
          const token = probeEnv?.[TOKEN_VAR];
          return Promise.resolve(token === undefined ? null : (probes[token] ?? usage(80, 60)));
        },
      },
    },
  };
  return { deps, launches };
}

const request = (account?: string) => ({
  repoRoot: dir,
  config,
  command: 'specrun plan',
  printHint: 'use --print for the text',
  account,
});

describe('openClaudeCode', () => {
  it('needs a terminal and names the print hint', async () => {
    const { deps, launches } = harness({ interactive: false });
    await expect(openClaudeCode(request(), deps)).rejects.toMatchObject({
      code: 'terminal-required',
      details: ['run it in a terminal, or use --print for the text'],
    });
    expect(launches).toEqual([]);
  });

  it('starts claude with the args, the cwd and the environment of the caller', async () => {
    const { deps, launches } = harness({ env: { HOME_MARK: 'lorem' } });
    const session = await openClaudeCode(request(), deps);
    const result = await session.start(['--flag', 'message'], { cwd: dir, fallback: 'x' });

    expect(result).toEqual({ code: 0 });
    expect(launches).toEqual([
      { cmd: 'claude', args: ['--flag', 'message'], cwd: dir, env: { HOME_MARK: 'lorem' } },
    ]);
  });

  it('returns the exit code of claude', async () => {
    const { deps } = harness({ result: { code: 3, error: null } });
    const session = await openClaudeCode(request(), deps);
    await expect(session.start([], { cwd: dir, fallback: 'x' })).resolves.toEqual({ code: 3 });
  });

  it('explains a missing claude binary with the fallback of the caller', async () => {
    const { deps } = harness({ result: { code: -1, error: 'spawn claude ENOENT' } });
    const session = await openClaudeCode(request(), deps);
    await expect(session.start([], { cwd: dir, fallback: 'use --print' })).rejects.toMatchObject({
      code: 'claude-missing',
      details: [
        'spawn claude ENOENT',
        'install Claude Code (https://claude.com/claude-code), or use --print',
      ],
    });
  });

  describe('accounts', () => {
    it('launches on the priority account', async () => {
      writeAccounts();
      const { deps, launches } = harness({ env: TOKEN_ENV });
      const session = await openClaudeCode(request(), deps);
      await session.start([], { cwd: dir, fallback: 'x' });
      expect(launches[0]?.env?.[TOKEN_VAR]).toBe('lorem-token');
    });

    it('launches on the named account', async () => {
      writeAccounts();
      const { deps, launches } = harness({ env: TOKEN_ENV });
      const session = await openClaudeCode(request('ipsum'), deps);
      await session.start([], { cwd: dir, fallback: 'x' });
      expect(launches[0]?.env?.[TOKEN_VAR]).toBe('ipsum-token');
    });

    it('moves on when the priority account is out for the week', async () => {
      writeAccounts();
      const { deps, launches } = harness({
        env: TOKEN_ENV,
        probes: { 'lorem-token': usage(80, 2), 'ipsum-token': usage(80, 60) },
      });
      const session = await openClaudeCode(request(), deps);
      await session.start([], { cwd: dir, fallback: 'x' });
      expect(launches[0]?.env?.[TOKEN_VAR]).toBe('ipsum-token');
      expect(deps.out.join('')).toContain(
        'Using account ipsum — lorem: week 2% left (resets in 2d 0h)',
      );
    });

    it('starts nothing when no account has capacity', async () => {
      writeAccounts();
      const { deps, launches } = harness({
        env: TOKEN_ENV,
        probes: { 'lorem-token': usage(80, 2), 'ipsum-token': usage(4, 60) },
      });
      await expect(openClaudeCode(request(), deps)).rejects.toMatchObject({
        code: 'account-none',
      });
      expect(launches).toEqual([]);
    });

    it('starts on a named low account with a warning', async () => {
      writeAccounts();
      const { deps, launches } = harness({
        env: TOKEN_ENV,
        probes: { 'lorem-token': usage(80, 2) },
      });
      const session = await openClaudeCode(request('lorem'), deps);
      await session.start([], { cwd: dir, fallback: 'x' });
      expect(launches[0]?.env?.[TOKEN_VAR]).toBe('lorem-token');
      expect(deps.err.join('')).toContain('warning: account lorem: week 2% left (resets in 2d 0h)');
    });

    it('fails on an unknown account before launching', async () => {
      writeAccounts();
      const { deps, launches } = harness({ env: TOKEN_ENV });
      await expect(openClaudeCode(request('dolor'), deps)).rejects.toMatchObject({
        code: 'account-unknown',
      });
      expect(launches).toEqual([]);
    });

    it('resolves the token through the injected resolver', async () => {
      writeAccounts();
      const { deps, launches } = harness();
      deps.claudeCode.accounts = {
        ...deps.claudeCode.accounts,
        resolveToken: (account) => Promise.resolve(`resolved-${account.name}`),
      };
      const session = await openClaudeCode(request('ipsum'), deps);
      await session.start([], { cwd: dir, fallback: 'x' });
      expect(launches[0]?.env?.[TOKEN_VAR]).toBe('resolved-ipsum');
    });
  });
});
