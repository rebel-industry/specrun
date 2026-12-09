import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedPrompter } from '../../test/fakes/fakePrompter.js';
import { writeArchivedHistory, SHELVED } from '../../test/fixtures/archive.js';
import { captureDeps, makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import type { InteractiveResult } from '../process/run.js';
import { offerImprove } from './offerImprove.js';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  rmSync(join(dir, '.git'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: GIT_ENV });
  // The account probe caches usage in the fake home; in real use that is outside the repo.
  writeFileSync(join(dir, '.gitignore'), '.test-home\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function configWith(improveEvery: number | null): Config {
  return ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }], improveEvery });
}

function mergeSpecs(count: number): string[] {
  const names = Array.from({ length: count }, (_, i) => `${100 + i}-invoice-export`);
  names.forEach((name, i) =>
    writeArchivedHistory(dir, name, [], undefined, undefined, `2026-01-${10 + i}T09:00:00.000Z`),
  );
  execFileSync('git', ['add', '-A'], { cwd: dir, env: GIT_ENV });
  execFileSync('git', ['commit', '-q', '-m', 'archives'], { cwd: dir, env: GIT_ENV });
  return names;
}

interface Offered {
  out: string;
  err: string;
  prompts: string[];
  launches: { cmd: string; cwd: string }[];
}

async function offer(
  archived: string[],
  {
    every = 3 as number | null,
    interactive = true,
    answers = ['y'],
    result = { code: 0, error: null } as InteractiveResult,
  } = {},
): Promise<Offered> {
  const scripted = createScriptedPrompter(answers);
  const launches: Offered['launches'] = [];
  const claudeCode = {
    launch: (cmd: string, _args: readonly string[], opts: { cwd?: string }) => {
      launches.push({ cmd, cwd: String(opts.cwd) });
      return Promise.resolve(result);
    },
  };
  const deps = { ...captureDeps(dir), interactive, prompter: () => scripted.prompter, claudeCode };
  await offerImprove({ repoRoot: dir, config: configWith(every), archived }, deps);
  return { out: deps.out.join(''), err: deps.err.join(''), prompts: scripted.prompts, launches };
}

describe('offerImprove', () => {
  it('asks and starts Claude in the repo root when a multiple is crossed', async () => {
    const names = mergeSpecs(3);
    const { out, prompts, launches } = await offer(names.slice(2));

    expect(out).toContain('3 specs merged.\n');
    expect(prompts).toEqual(['Run specrun improve focused on the last 3? [Y/n] ']);
    expect(launches).toEqual([{ cmd: 'claude', cwd: dir }]);
  });

  it('stays quiet while no multiple is crossed', async () => {
    const names = mergeSpecs(4);
    const { out, prompts, launches } = await offer(names.slice(3), { answers: [] });

    expect(out + prompts.join('')).toBe('');
    expect(launches).toEqual([]);
  });

  it('asks once when several multiples were crossed', async () => {
    const names = mergeSpecs(6);
    const { prompts } = await offer(names.slice(1), { answers: ['n'] });
    expect(prompts).toHaveLength(1);
  });

  it('points to the command after no', async () => {
    const { out, launches } = await offer(mergeSpecs(3).slice(2), { answers: ['n'] });
    expect(out).toContain('Later: specrun improve\n');
    expect(launches).toEqual([]);
  });

  it('counts Ctrl+C as no', async () => {
    const names = mergeSpecs(3);
    const cancelling = {
      ...createScriptedPrompter([]).prompter,
      confirm: () => Promise.reject(new SpecrunError('cancelled', 'Cancelled')),
    };
    const deps = { ...captureDeps(dir), interactive: true, prompter: () => cancelling };
    await offerImprove({ repoRoot: dir, config: configWith(3), archived: names.slice(2) }, deps);
    expect(deps.out.join('')).toContain('Later: specrun improve\n');
  });

  it('prints nothing without a terminal', async () => {
    const { out, err, launches } = await offer(mergeSpecs(3).slice(2), {
      interactive: false,
      answers: [],
    });
    expect(out + err).toBe('');
    expect(launches).toEqual([]);
  });

  it('does nothing when improveEvery is null', async () => {
    const { out, launches } = await offer(mergeSpecs(3).slice(2), { every: null, answers: [] });
    expect(out).toBe('');
    expect(launches).toEqual([]);
  });

  it('does not count shelved specs as added', async () => {
    const names = mergeSpecs(2);
    writeArchivedHistory(dir, '200-shelved', [], SHELVED);
    const { out } = await offer(['200-shelved', ...names.slice(1)], { answers: [] });
    expect(out).toBe('');
  });

  it('only warns when Claude cannot start', async () => {
    const { err, out } = await offer(mergeSpecs(3).slice(2), {
      result: { code: null, error: 'spawn claude ENOENT' } as unknown as InteractiveResult,
    });
    expect(err).toContain('warning: Could not start claude');
    expect(out).not.toContain('warning');
  });
});
