import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureDeps,
  eventLine,
  makeTempRepo,
  writeDemoSpec,
} from '../../../test/fixtures/specRepo.js';
import { createProgram } from '../program.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function set(...args: string[]): Promise<void> {
  await createProgram(captureDeps(dir)).parseAsync(['node', 'specrun', 'set', ...args]);
}

describe('specrun set', () => {
  it('appends manual.status to the checkout events without a worktree', async () => {
    const specDir = writeDemoSpec(dir);
    await set('demo', 'D-1', 'done', '--reason', 'finished by hand');
    const [line] = readFileSync(join(specDir, 'events.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(line ?? '')).toMatchObject({
      t: 'manual.status',
      task: 'D-1',
      status: 'done',
      reason: 'finished by hand',
    });
  });

  it('prefers the worktree events file', async () => {
    const specDir = writeDemoSpec(dir);
    const worktree = join(dir, '.specrun', 'worktrees', 'demo');
    const worktreeSpec = writeDemoSpec(worktree, worktree);
    await set('demo', 'D-2', 'blocked', '--reason', 'x');
    expect(readFileSync(join(worktreeSpec, 'events.jsonl'), 'utf8')).toContain('manual.status');
    expect(() => readFileSync(join(specDir, 'events.jsonl'))).toThrow();
  });

  it('refuses while a run holds the lock', async () => {
    writeDemoSpec(dir);
    mkdirSync(join(dir, '.specrun', 'locks'), { recursive: true });
    writeFileSync(join(dir, '.specrun', 'locks', 'demo.lock'), `${process.pid}\n`);
    await expect(set('demo', 'D-1', 'done', '--reason', 'x')).rejects.toThrow(/holds the lock/);
  });

  it('rejects unknown tasks and statuses', async () => {
    writeDemoSpec(dir);
    await expect(set('demo', 'X-9', 'done', '--reason', 'x')).rejects.toThrow(/not in spec/);
    await expect(set('demo', 'D-1', 'interrupted', '--reason', 'x')).rejects.toThrow(/Invalid/);
  });

  describe('parked work', () => {
    const park = (specDir: string): void =>
      writeFileSync(
        join(specDir, 'events.jsonl'),
        eventLine({
          t: 'task.blocked',
          task: 'D-1',
          reason: 'lorem',
          source: 'verify',
          parkedRef: 'refs/specrun/parked/demo/D-1',
        }),
      );

    it.each(['todo', 'done'])('refuses %s with the hints', async (target) => {
      park(writeDemoSpec(dir));
      const error = await set('demo', 'D-1', target, '--reason', 'x').catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'parked-work' });
      expect((error as Error).message).toContain('D-1 has parked work (blocked: verify)');
      expect((error as Error).message).toContain('specrun run demo');
      expect((error as Error).message).toContain('--discard-work');
    });

    it('accepts --discard-work and then treats the task as not parked', async () => {
      const specDir = writeDemoSpec(dir);
      park(specDir);
      await set('demo', 'D-1', 'todo', '--reason', 'x', '--discard-work');
      await set('demo', 'D-1', 'done', '--reason', 'y');
      expect(readFileSync(join(specDir, 'events.jsonl'), 'utf8')).toContain('manual.status');
    });

    it('always allows blocked', async () => {
      park(writeDemoSpec(dir));
      await set('demo', 'D-1', 'blocked', '--reason', 'x');
    });

    it('does not refuse when nothing is parked', async () => {
      writeDemoSpec(dir);
      await set('demo', 'D-1', 'todo', '--reason', 'x');
    });
  });
});
