import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureDeps,
  eventLine,
  makeTempRepo,
  writeDemoSpec,
} from '../../../test/fixtures/specRepo.js';
import { writeArchivedHistory } from '../../../test/fixtures/archive.js';
import { doneTask } from '../../../test/fixtures/taskEvents.js';
import { createProgram } from '../program.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function status(...args: string[]): Promise<string> {
  const deps = captureDeps(dir);
  await createProgram(deps).parseAsync(['node', 'specrun', 'status', ...args]);
  return deps.out.join('');
}

const blocked = (task: string): string =>
  eventLine({ t: 'task.blocked', task, reason: 'stuck', source: 'agent' });

describe('specrun status', () => {
  it('lists one line per spec', async () => {
    const specDir = writeDemoSpec(dir);
    writeFileSync(join(specDir, 'events.jsonl'), blocked('D-1'));
    const output = await status();
    expect(output).toMatch(/demo\s+0\/2\s+1 blocked/);
    expect(JSON.parse(await status('--json'))).toEqual([
      {
        name: 'demo',
        done: 0,
        total: 2,
        blocked: 1,
        workspace: 'checkout',
        runningPid: null,
        unreviewed: { deviations: 0, improvements: 0, proposedAdrs: 0 },
        readyToClose: false,
      },
    ]);
  });

  it('shows the step before the close of a finished spec', async () => {
    const specDir = writeDemoSpec(dir);
    const eventsFile = join(specDir, 'events.jsonl');
    expect(await status('demo')).toContain('next:     specrun run demo\n');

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
    writeFileSync(eventsFile, doneTask('D-1', 5, 0.1, completed) + doneTask('D-2', 5, 0.1));
    expect(await status()).toMatch(/demo\s+2\/2\s+review: 1 deviation\n/);
    expect(await status('demo')).toContain('next:     specrun review demo\n');

    writeFileSync(eventsFile, doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1));
    expect(await status()).toMatch(/demo\s+2\/2\s+ready to close\n/);
    expect(await status('demo')).toContain('next:     specrun close demo\n');
    expect(JSON.parse(await status('demo', '--json'))).toMatchObject({ readyToClose: true });
  });

  it('shows the task table with worktree info, preferring the worktree events', async () => {
    const specDir = writeDemoSpec(dir);
    writeFileSync(join(specDir, 'events.jsonl'), '');
    const worktree = join(dir, '.specrun', 'worktrees', 'demo');
    const worktreeSpec = writeDemoSpec(worktree, worktree);
    writeFileSync(join(worktreeSpec, 'events.jsonl'), blocked('D-2'));
    const output = await status('demo');
    expect(output).toMatch(/D-2\s+Second\s+M\s+strong\s+blocked/);
    expect(output).toMatch(/D-1\s+First\s+S\s+default\s+todo/);
    expect(output).toContain(`worktree: ${worktree}`);
    expect(output).toContain('not running');
  });

  it('shows the shared branch of a spec that last ran on specrun/all in place', async () => {
    const specDir = writeDemoSpec(dir);
    const configFile = join(dir, 'specrun.config.json');
    const config = JSON.parse(readFileSync(configFile, 'utf8')) as object;
    writeFileSync(configFile, JSON.stringify({ ...config, worktree: false }));
    const started = eventLine({
      t: 'run.started',
      spec: 'demo',
      branch: 'specrun/all',
      base: 'HEAD',
      version: '0.0.0',
      options: { workspace: 'shared' },
    });
    writeFileSync(join(specDir, 'events.jsonl'), started);
    expect(await status('demo')).toContain('branch:   specrun/all\n');
    expect(JSON.parse(await status('demo', '--json'))).toMatchObject({ branch: 'specrun/all' });
  });

  it('shows running (pid N) while the lock holder is alive', async () => {
    writeDemoSpec(dir);
    mkdirSync(join(dir, '.specrun', 'locks'), { recursive: true });
    writeFileSync(join(dir, '.specrun', 'locks', 'demo.lock'), `${process.pid}\n`);
    expect(await status('demo')).toContain(`running (pid ${process.pid})`);
    const parsed = JSON.parse(await status('demo', '--json')) as { runningPid: number };
    expect(parsed.runningPid).toBe(process.pid);
  });

  it('lists shelved specs after the live ones', async () => {
    writeDemoSpec(dir);
    const archived = join(dir, 'specrun', 'specs', 'archive', 'old');
    mkdirSync(archived, { recursive: true });
    const outcome = {
      kind: 'shelved',
      shelvedAt: '2026-11-16T10:00:00.000Z',
      reason: 'wrong approach',
      branch: 'specrun/old',
      remote: 'origin',
      tip: 'abc1234def',
    };
    writeFileSync(
      join(archived, 'history.json'),
      JSON.stringify({
        version: 1,
        spec: 'old',
        title: 'Old',
        archivedAt: '2026-11-16T10:00:00.000Z',
        commit: 'abc',
        outcome,
        samples: [],
        deviations: [],
      }),
    );

    const output = await status();
    expect(output).toMatch(/demo\s+0\/2\n\nShelved, not merged \(specrun unshelve <spec>\):\n/);
    expect(output).toMatch(/old\s+0 done\s+specrun\/old\s+origin\s+2026-11-16\s+wrong approach/);
    expect(JSON.parse(await status('--json'))).toContainEqual({
      name: 'old',
      done: 0,
      workspace: 'shelved',
      shelved: outcome,
    });
    await expect(status('old')).rejects.toThrow('Spec "old" is shelved since 2026-11-16');
  });

  it('fails for an unknown spec', async () => {
    writeDemoSpec(dir);
    await expect(status('nope')).rejects.toThrow(/not found/);
  });

  it('shows block, parked and next action per task', async () => {
    const specDir = writeDemoSpec(dir);
    const parkedRef = 'refs/specrun/parked/demo/D-1';
    writeFileSync(
      join(specDir, 'events.jsonl'),
      [
        eventLine({ t: 'task.blocked', task: 'D-1', reason: 'lorem', source: 'agent', parkedRef }),
        '',
      ].join(''),
    );
    const output = await status('demo');
    expect(output).toMatch(/ID\s+TITLE\s+SIZE\s+MODEL\s+STATUS\s+PARKED\s+NEXT\s+TURNS\s+COST/);
    expect(output).toMatch(
      /D-1\s+First\s+S\s+default\s+blocked \(agent\)\s+parked\s+--retry-blocked/,
    );
    const parsed = JSON.parse(await status('demo', '--json')) as {
      tasks: { id: string; block: unknown; parkedRef: unknown; next: unknown }[];
    };
    expect(parsed.tasks[0]).toMatchObject({
      block: { reason: 'lorem', source: 'agent' },
      parkedRef,
      next: 'wait-retry',
    });
    expect(parsed.tasks[1]).toMatchObject({ block: null, parkedRef: null, next: 'start' });
  });

  describe('improve countdown', () => {
    const archive = (count: number): void => {
      for (let i = 0; i < count; i++) {
        writeArchivedHistory(
          dir,
          `00${i}-feature`,
          [],
          undefined,
          undefined,
          `2026-01-0${i + 1}T09:00:00.000Z`,
        );
      }
    };
    const setEvery = (improveEvery: number | null): void =>
      writeFileSync(
        join(dir, 'specrun.config.json'),
        JSON.stringify({ verify: [{ name: 'ok', command: 'true' }], improveEvery }),
      );

    it('is shown below the tables', async () => {
      writeDemoSpec(dir);
      archive(7);
      expect(await status()).toMatch(/demo\s+0\/2\n\nNext improve offer: after 3 more specs\n$/);
    });

    it('is shown below "No specs found"', async () => {
      writeFileSync(
        join(dir, 'specrun.config.json'),
        JSON.stringify({ verify: [{ name: 'ok', command: 'true' }] }),
      );
      archive(2);
      expect(await status()).toBe(
        'No specs found under specrun/specs/\n\nNext improve offer: after 8 more specs\n',
      );
    });

    it('says "1 more spec"', async () => {
      writeDemoSpec(dir);
      archive(9);
      expect(await status()).toContain('after 1 more spec\n');
    });

    it('is hidden with --json, --project, improveEvery null and without merged specs', async () => {
      writeDemoSpec(dir);
      expect(await status()).not.toContain('Next improve offer');
      archive(3);
      expect(await status('--json')).not.toContain('Next improve offer');
      expect(await status('--project', 'x').catch(() => '')).not.toContain('Next improve offer');
      setEvery(null);
      expect(await status()).not.toContain('Next improve offer');
    });
  });
});
