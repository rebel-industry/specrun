import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { SHELVED, writeArchivedHistory } from '../../test/fixtures/archive.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { captureDeps, eventLine, makeTempRepo } from '../../test/fixtures/specRepo.js';
import { HistorySchema } from '../archive/history.js';
import { createProgram } from './program.js';

let dir: string;

function writeConfig(withProjects: boolean): void {
  writeFileSync(
    join(dir, 'specrun.config.json'),
    JSON.stringify({
      verify: [{ name: 'ok', command: 'true' }],
      ...(withProjects
        ? {
            projects: [
              { name: 'bro', root: 'apps/bro' },
              { name: 'simulator', root: 'apps/simulator' },
            ],
          }
        : {}),
    }),
  );
}

function writeSpec(name: string, projects?: string[]): string {
  const specDir = join(dir, 'specrun', 'specs', name);
  mkdirSync(join(specDir, 'tasks'), { recursive: true });
  writeFileSync(
    join(specDir, 'tasks.yaml'),
    stringify({
      title: name,
      ...(projects === undefined ? {} : { projects }),
      tasks: [{ id: 'T-1', title: 'First', phase: 1, needs: [], model: 'default', size: 'S' }],
    }),
  );
  writeFileSync(join(specDir, 'tasks', 'T-1.md'), '# T-1\n');
  return specDir;
}

async function run(...args: string[]): Promise<{ out: string; err: string }> {
  const deps = captureDeps(dir);
  await createProgram(deps).parseAsync(['node', 'specrun', ...args]);
  return { out: deps.out.join(''), err: deps.err.join('') };
}

const completed = (deviation: string): string =>
  eventLine({
    t: 'task.completed',
    task: 'T-1',
    sessionId: null,
    payload: {
      summary: 's',
      commitMessage: 'm',
      notes: [],
      deviations: [{ kind: 'scope', what: deviation, why: 'needed' }],
    },
  });

beforeEach(() => {
  dir = makeTempRepo();
  writeConfig(true);
  writeSpec('010-task-manager');
  writeSpec('011-unit-export', ['bro', 'simulator']);
  writeSpec('012-bro-only', ['bro']);
  writeFileSync(
    join(dir, 'specrun', 'specs', '011-unit-export', 'events.jsonl'),
    doneTask('T-1', 10, 0.3, completed('both')),
  );
  writeFileSync(
    join(dir, 'specrun', 'specs', '012-bro-only', 'events.jsonl'),
    doneTask('T-1', 10, 0.3, completed('bro')),
  );
  writeArchivedHistory(dir, 'old-sim', [], undefined, ['simulator']);
  writeArchivedHistory(dir, 'old-plain', []);
  writeArchivedHistory(dir, 'old-shelved', [], SHELVED, ['bro']);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('status in project mode', () => {
  it('shows a Projects column right after the spec name', async () => {
    const { out } = await run('status');
    expect(out).toMatch(/010-task-manager\s+—\s+0\/1/);
    expect(out).toMatch(/011-unit-export\s+bro, simulator\s+1\/1/);
    expect(out).toMatch(/old-shelved\s+bro\s+1 done/);
  });

  it('adds projects to the JSON, [] when untagged', async () => {
    const list = JSON.parse((await run('status', '--json')).out) as {
      name: string;
      projects: string[];
    }[];
    const byName = Object.fromEntries(list.map((s) => [s.name, s.projects]));
    expect(byName['010-task-manager']).toEqual([]);
    expect(byName['011-unit-export']).toEqual(['bro', 'simulator']);
    expect(byName['old-shelved']).toEqual(['bro']);
  });

  it('filters by project, a cross-project spec matches each of its projects', async () => {
    const sim = (await run('status', '--project', 'simulator')).out;
    expect(sim).toContain('011-unit-export');
    expect(sim).not.toContain('012-bro-only');
    expect(sim).not.toContain('010-task-manager');
    const bro = (await run('status', '--project', 'bro')).out;
    expect(bro).toContain('011-unit-export');
    expect(bro).toContain('012-bro-only');
    expect(bro).toContain('old-shelved');
  });

  it('prints the usual empty output when nothing matches', async () => {
    rmSync(join(dir, 'specrun', 'specs', '011-unit-export'), { recursive: true });
    rmSync(join(dir, 'specrun', 'specs', '012-bro-only'), { recursive: true });
    rmSync(join(dir, 'specrun', 'specs', 'archive'), { recursive: true });
    expect((await run('status', '--project', 'bro')).out).toContain('No specs found');
  });

  it('warns for an untagged spec in single-spec status', async () => {
    const { err } = await run('status', '010-task-manager');
    expect(err).toContain(
      "specrun/specs/010-task-manager/tasks.yaml: no projects — every project's verify steps run",
    );
    expect((await run('status', '011-unit-export')).err).toBe('');
  });

  it('rejects an unknown project listing the configured ones', async () => {
    await expect(run('status', '--project', 'nope')).rejects.toMatchObject({
      code: 'spec-invalid',
      details: ['configured: bro, simulator'],
    });
  });
});

describe('--project on stats and deviations', () => {
  it('stats keeps the matching active and archived specs', async () => {
    const json = JSON.parse((await run('stats', '--project', 'simulator', '--json')).out) as {
      specs: string[];
    };
    expect(json.specs).toEqual(['011-unit-export', 'old-sim']);
  });

  it('stats intersects with named specs and gives nothing without a match', async () => {
    const some = JSON.parse(
      (await run('stats', '012-bro-only', '011-unit-export', '--project', 'simulator', '--json'))
        .out,
    ) as { specs: string[] };
    expect(some.specs).toEqual(['011-unit-export']);
    const none = JSON.parse(
      (await run('stats', '012-bro-only', '--project', 'simulator', '--json')).out,
    ) as { specs: string[]; samples: unknown[] };
    expect(none.specs).toEqual([]);
    expect(none.samples).toEqual([]);
  });

  it('deviations counts a cross-project spec for each project', async () => {
    expect((await run('deviations', '--project', 'simulator')).out).toContain('both');
    expect((await run('deviations', '--project', 'simulator')).out).not.toContain('bro —');
    const bro = (await run('deviations', '--project', 'bro')).out;
    expect(bro).toContain('012-bro-only/T-1');
    expect(bro).toContain('011-unit-export/T-1');
  });

  it('deviations prints the empty output when nothing matches', async () => {
    expect((await run('deviations', '010-task-manager', '--project', 'bro')).out).toBe(
      'No deviations reported.\n',
    );
  });

  it('rejects unknown names', async () => {
    await expect(run('stats', '--project', 'nope')).rejects.toMatchObject({ code: 'spec-invalid' });
    await expect(run('deviations', '--project', 'nope')).rejects.toMatchObject({
      code: 'spec-invalid',
    });
  });
});

describe('single-map mode', () => {
  it('rejects --project', async () => {
    writeConfig(false);
    for (const command of ['status', 'stats', 'deviations']) {
      await expect(run(command, '--project', 'bro')).rejects.toThrow('no projects are configured');
    }
  });

  it('keeps the status JSON free of projects', async () => {
    writeConfig(false);
    rmSync(join(dir, 'specrun', 'specs', '011-unit-export'), { recursive: true });
    rmSync(join(dir, 'specrun', 'specs', '012-bro-only'), { recursive: true });
    const list = JSON.parse((await run('status', '--json')).out) as object[];
    expect(list.every((s) => !('projects' in s))).toBe(true);
  });
});

describe('history.json', () => {
  it('parses without projects', () => {
    const parsed = HistorySchema.parse({
      version: 1,
      spec: 'old',
      title: 'old',
      archivedAt: '2026-01-01T09:00:00.000Z',
      commit: 'abcdef1',
      samples: [],
      deviations: [],
    });
    expect(parsed.projects).toEqual([]);
  });
});
