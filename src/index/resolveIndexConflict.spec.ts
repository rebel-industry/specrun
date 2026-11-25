import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdr } from '../../test/fixtures/adr.js';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { resolveIndexConflict } from './resolveIndexConflict.js';
import { generateIndex, generateIndexes, writeIndexes } from './syncIndex.js';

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

describe('resolveIndexConflict in project mode', () => {
  const projectConfig = ConfigSchema.parse({
    verify: [{ name: 'ok', command: 'true' }],
    projects: [{ name: 'bro', root: 'tools/bro' }],
  });
  const broIndex = 'tools/bro/specrun/INDEX.md';
  const conflicted = '<<<<<<< HEAD\n=======\n>>>>>>> branch\n';

  function writeTaggedAdr(): void {
    mkdirSync(join(dir, projectConfig.adrDir), { recursive: true });
    writeFileSync(
      join(dir, projectConfig.adrDir, 'unit-export-json.md'),
      [
        '---',
        'id: unit-export-json',
        'title: Units are exported as JSON',
        'status: accepted',
        'date: 2026-11-01',
        'keywords: [unit export, json, format]',
        'projects: [bro]',
        '---',
        '## Context',
        '## Options considered',
        '## Decision',
        '## Consequences',
        '',
      ].join('\n'),
    );
  }

  it('regenerates and stages a conflicted project index', async () => {
    writeTaggedAdr();
    writeIndexes(dir, projectConfig);
    writeFileSync(join(dir, broIndex), conflicted);

    expect(await resolveIndexConflict(dir, projectConfig, git, [broIndex])).toEqual([]);
    const expected = generateIndexes(dir, projectConfig).find((index) => index.path === broIndex);
    expect(readFileSync(join(dir, broIndex), 'utf8')).toBe(expected?.text);
    expect(calls).toEqual([`add ${broIndex}`, 'conclude']);
  });

  it('leaves a conflict in another file and stages only the index', async () => {
    writeTaggedAdr();
    writeIndexes(dir, projectConfig);
    writeFileSync(join(dir, broIndex), conflicted);

    const left = await resolveIndexConflict(dir, projectConfig, git, [
      'tools/bro/CLAUDE.md',
      broIndex,
    ]);
    expect(left).toEqual(['tools/bro/CLAUDE.md']);
    expect(calls).toEqual([`add ${broIndex}`]);
  });
});
