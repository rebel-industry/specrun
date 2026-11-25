import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { writeIndex } from '../index/syncIndex.js';
import { runRepoCheck } from './repoCheck.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function writeMap(): void {
  write('src/a.ts', '');
  write(
    `${config.featuresDir}/README.md`,
    [
      '# Features',
      '',
      '```mermaid',
      'flowchart LR',
      '  board_turns[Turns]',
      '```',
      '',
      '## Features',
      '',
      '| ID | Title | Summary |',
      '| --- | --- | --- |',
      '| [board/turns](board/turns.md) | Turns | s |',
      '',
    ].join('\n'),
  );
  write(
    `${config.featuresDir}/board/turns.md`,
    [
      '---',
      'id: board/turns',
      'title: Turns',
      'status: draft',
      'code: [src/a.ts]',
      'keywords: [turn order, active player, round]',
      '---',
      '## Purpose',
      'p',
      '## Capabilities',
      '- one',
      '- two',
      '- three',
      '## Expectations',
      '- e',
      '',
    ].join('\n'),
  );
}

function writeAdr(): void {
  write(
    `${config.adrDir}/yaml-export.md`,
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

describe('runRepoCheck', () => {
  it('returns null without a feature map and without ADRs', () => {
    expect(runRepoCheck(dir, config)).toBeNull();
  });

  it('checks a map without ADRs', () => {
    writeMap();
    writeIndex(dir, config);
    const result = runRepoCheck(dir, config);
    expect(result).toEqual({ problems: [], features: 1, adrs: 0 });
  });

  it('checks ADRs without a map', () => {
    writeAdr();
    writeIndex(dir, config);
    const result = runRepoCheck(dir, config);
    expect(result).toEqual({ problems: [], features: 0, adrs: 1 });
  });

  it('checks both', () => {
    writeMap();
    writeAdr();
    writeIndex(dir, config);
    expect(runRepoCheck(dir, config)).toEqual({ problems: [], features: 1, adrs: 1 });
  });

  it('warns about a missing index file', () => {
    writeMap();
    expect(runRepoCheck(dir, config)?.problems).toEqual([
      {
        path: config.indexFile,
        message: 'index file is missing — run specrun index',
        level: 'warning',
      },
    ]);
  });

  it('reports a stale index as an error', () => {
    writeMap();
    writeIndex(dir, config);
    writeAdr();
    expect(runRepoCheck(dir, config)?.problems).toEqual([
      { path: config.indexFile, message: 'index is stale — run specrun index', level: 'error' },
    ]);
  });
});
