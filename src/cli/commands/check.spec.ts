import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDeps, makeTempRepo, writeDemoSpec } from '../../../test/fixtures/specRepo.js';
import { loadConfig } from '../../config/loadConfig.js';
import { writeIndex } from '../../index/syncIndex.js';
import { createProgram } from '../program.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  writeDemoSpec(dir);
  process.exitCode = undefined;
});
afterEach(() => {
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function writeAdr(): void {
  const adrDir = loadConfig(dir).adrDir;
  mkdirSync(join(dir, adrDir), { recursive: true });
  writeFileSync(
    join(dir, adrDir, 'yaml-export.md'),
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

async function check(): Promise<string> {
  const deps = captureDeps(dir);
  await createProgram(deps).parseAsync(['node', 'specrun', 'check']);
  return deps.out.join('');
}

describe('specrun check', () => {
  it('prints the OK line and exits 0', async () => {
    writeAdr();
    writeIndex(dir, loadConfig(dir));
    expect(await check()).toBe('OK — 0 features, 1 ADRs, index up to date\n');
    expect(process.exitCode).toBeUndefined();
  });

  it('prints the error count and exits 1 for a stale index', async () => {
    writeAdr();
    writeIndex(dir, loadConfig(dir));
    writeFileSync(join(dir, loadConfig(dir).indexFile), 'outdated\n');
    const out = await check();
    expect(out).toContain('index is stale — run specrun index');
    expect(out).toContain('1 errors, 0 warnings');
    expect(process.exitCode).toBe(1);
  });

  it('prints the nothing-there line and exits 0', async () => {
    expect(await check()).toContain('No feature map or ADRs (');
    expect(process.exitCode).toBeUndefined();
  });
});
