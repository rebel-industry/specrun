import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { ConfigSchema } from '../config/configSchema.js';
import { runnableSpecLines, runnableSpecs } from './runnableSpecs.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  writeDemoSpec(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('runnableSpecs', () => {
  it('reads the state from the spec own worktree', () => {
    const worktree = join(dir, '.specrun', 'worktrees', 'demo');
    const copy = writeDemoSpec(worktree);
    expect(runnableSpecs(dir, config)).toEqual([
      { spec: 'demo', done: 0, total: 2, runnable: 1, retryBlocked: false },
    ]);
    writeFileSync(join(copy, 'events.jsonl'), doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0));
    expect(runnableSpecs(dir, config)).toEqual([]);
  });

  it('leaves out a spec that fails to load', () => {
    mkdirSync(join(dir, 'specrun', 'specs', 'broken'), { recursive: true });
    writeFileSync(join(dir, 'specrun', 'specs', 'broken', 'tasks.yaml'), 'tasks: [');
    expect(runnableSpecs(dir, config).map((s) => s.spec)).toEqual(['demo']);
  });
});

describe('runnableSpecLines', () => {
  it('says so when nothing is runnable', () => {
    expect(runnableSpecLines([])).toBe('Nothing to run\n');
  });
});
