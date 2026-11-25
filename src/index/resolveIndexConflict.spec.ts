import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdr } from '../../test/fixtures/adr.js';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { resolveIndexConflict } from './resolveIndexConflict.js';
import { generateIndex } from './syncIndex.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
let dir: string;
let calls: string[];
const git = {
  addPaths: (paths: readonly string[]): Promise<void> => {
    calls.push(`add ${paths.join(' ')}`);
    return Promise.resolve();
  },
  concludeMerge: (): Promise<string> => {
    calls.push('conclude');
    return Promise.resolve('3f9c2ab');
  },
};

beforeEach(() => {
  dir = makeTempRepo();
  calls = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('resolveIndexConflict', () => {
  it('leaves conflicts without the index untouched', async () => {
    expect(await resolveIndexConflict(dir, config, git, ['src/app.ts'])).toEqual(['src/app.ts']);
    expect(calls).toEqual([]);
  });

  it('regenerates and stages the index, concluding a merge with nothing else left', async () => {
    writeAdr(dir, config, 'yaml-export', 'Export is a YAML folder');
    writeFileSync(join(dir, config.indexFile), '<<<<<<< HEAD\n=======\n>>>>>>> branch\n');

    expect(await resolveIndexConflict(dir, config, git, [config.indexFile])).toEqual([]);
    expect(readFileSync(join(dir, config.indexFile), 'utf8')).toBe(
      generateIndex(dir, config)?.text,
    );
    expect(calls).toEqual([`add ${config.indexFile}`, 'conclude']);
  });

  it('returns the other conflicts and leaves the merge open', async () => {
    writeAdr(dir, config, 'yaml-export', 'Export is a YAML folder');
    const left = await resolveIndexConflict(dir, config, git, [config.indexFile, 'src/app.ts']);
    expect(left).toEqual(['src/app.ts']);
    expect(calls).toEqual([`add ${config.indexFile}`]);
  });

  it('keeps the index conflicted when there is nothing to index', async () => {
    expect(await resolveIndexConflict(dir, config, git, [config.indexFile])).toEqual([
      config.indexFile,
    ]);
    expect(calls).toEqual([]);
  });
});
