import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { generateIndex, writeIndex } from './syncIndex.js';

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
