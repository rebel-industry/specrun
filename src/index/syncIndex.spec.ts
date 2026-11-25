import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { generateIndex, generateIndexes, writeIndex, writeIndexes } from './syncIndex.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeAdr(): void {
  mkdirSync(join(dir, config.adrDir), { recursive: true });
  writeFileSync(
    join(dir, config.adrDir, 'yaml-export.md'),
    [
      '---',
      'id: yaml-export',
      'title: Export is a YAML folder',
      'status: accepted',
      'date: 2026-11-01',
      'keywords: [export, yaml, snapshot]',
      '---',
      '## Context',
      '## Options considered',
      '## Decision',
      '## Consequences',
      '',
    ].join('\n'),
  );
}

describe('syncIndex', () => {
  it('returns null when there is nothing to index', () => {
    expect(generateIndex(dir, config)).toBeNull();
    expect(writeIndex(dir, config)).toBeNull();
  });

  it('writes the index, creating its folder, and reports unchanged afterwards', () => {
    writeAdr();
    const first = writeIndex(dir, config);
    expect(first).toEqual({ path: config.indexFile, features: 0, decisions: 1, changed: true });
    expect(readFileSync(join(dir, config.indexFile), 'utf8')).toBe(
      generateIndex(dir, config)?.text,
    );
    expect(writeIndex(dir, config)?.changed).toBe(false);
  });

  it('rewrites a stale file', () => {
    writeAdr();
    writeIndex(dir, config);
    writeFileSync(join(dir, config.indexFile), 'stale\n');
    expect(writeIndex(dir, config)?.changed).toBe(true);
  });
});

describe('syncIndex in project mode', () => {
  const projectConfig = ConfigSchema.parse({
    verify: [{ name: 'ok', command: 'true' }],
    projects: [
      { name: 'bro', root: 'tools/bro', summary: 'Unit editor' },
      { name: 'simulator', root: 'tools/simulator' },
      { name: 'engine', root: 'engine' },
    ],
  });

  function writeFile(path: string, content: string): void {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  function writeProjectMap(featuresDir: string, id: string): void {
    writeFile(
      `${featuresDir}/README.md`,
      [
        '# Features',
        '',
        '## Features',
        '',
        '| ID | Title | Summary |',
        '| --- | --- | --- |',
        `| [${id}](${id}.md) | Class editor | Edit unit classes |`,
        '',
      ].join('\n'),
    );
  }

  function writeTaggedAdr(id: string, projects: string[]): void {
    writeFile(
      `${projectConfig.adrDir}/${id}.md`,
      [
        '---',
        `id: ${id}`,
        'title: Replays are stored as JSON lines',
        'status: accepted',
        'date: 2026-11-01',
        'keywords: [replay, json lines, storage]',
        `projects: [${projects.join(', ')}]`,
        '---',
        '## Context',
        '## Options considered',
        '## Decision',
        '## Consequences',
        '',
      ].join('\n'),
    );
  }

  it('writes every project index and the root overview; a project without content gets none', () => {
    writeProjectMap('tools/bro/specrun/features', 'editor/classes');
    writeTaggedAdr('replay-json-lines', ['simulator']);
    writeAdr();

    const written = writeIndexes(dir, projectConfig);

    expect(written).toEqual([
      {
        path: 'tools/bro/specrun/INDEX.md',
        scope: { kind: 'project', project: 'bro' },
        features: 1,
        decisions: 0,
        changed: true,
      },
      {
        path: 'tools/simulator/specrun/INDEX.md',
        scope: { kind: 'project', project: 'simulator' },
        features: 0,
        decisions: 1,
        changed: true,
      },
      {
        path: projectConfig.indexFile,
        scope: { kind: 'overview', projects: 3 },
        features: 0,
        decisions: 1,
        changed: true,
      },
    ]);
    expect(existsSync(join(dir, 'engine/specrun/INDEX.md'))).toBe(false);
    for (const index of generateIndexes(dir, projectConfig)) {
      expect(readFileSync(join(dir, index.path), 'utf8')).toBe(index.text);
    }
    const simulator = readFileSync(join(dir, 'tools/simulator/specrun/INDEX.md'), 'utf8');
    expect(simulator).toContain('- `replay-json-lines` accepted');
    expect(simulator).not.toContain('yaml-export');
    const root = readFileSync(join(dir, projectConfig.indexFile), 'utf8');
    expect(root).toContain(
      [
        '- `bro` tools/bro — Unit editor · index: tools/bro/specrun/INDEX.md',
        '- `simulator` tools/simulator · index: tools/simulator/specrun/INDEX.md',
        '- `engine` engine',
      ].join('\n'),
    );
    expect(root).toContain('- `yaml-export` accepted');
    expect(root).not.toContain('replay-json-lines');
    expect(writeIndexes(dir, projectConfig).every((index) => !index.changed)).toBe(true);
  });

  it('keeps writeIndex returning the root index while writing all of them', () => {
    writeProjectMap('tools/bro/specrun/features', 'editor/classes');
    expect(writeIndex(dir, projectConfig)).toEqual({
      path: projectConfig.indexFile,
      features: 0,
      decisions: 0,
      changed: true,
    });
    expect(existsSync(join(dir, 'tools/bro/specrun/INDEX.md'))).toBe(true);
  });

  it('writes nothing without project maps and ADRs', () => {
    expect(writeIndexes(dir, projectConfig)).toEqual([]);
    expect(writeIndex(dir, projectConfig)).toBeNull();
  });
});
