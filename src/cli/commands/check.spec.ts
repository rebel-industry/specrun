import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDeps, makeTempRepo, writeDemoSpec } from '../../../test/fixtures/specRepo.js';
import { loadConfig } from '../../config/loadConfig.js';
import { writeIndexes } from '../../index/syncIndex.js';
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
    writeIndexes(dir, loadConfig(dir));
    expect(await check()).toBe('OK — 0 features, 1 ADRs, index up to date\n');
    expect(process.exitCode).toBeUndefined();
  });

  it('prints the error count and exits 1 for a stale index', async () => {
    writeAdr();
    writeIndexes(dir, loadConfig(dir));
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

describe('specrun check in project mode', () => {
  function writeFile(path: string, content: string): void {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }

  function writeProjectConfig(): void {
    writeFile(
      'specrun.config.json',
      JSON.stringify({
        verify: [{ name: 'ok', command: 'true' }],
        projects: [
          { name: 'bro', root: 'tools/bro' },
          { name: 'simulator', root: 'tools/simulator' },
          { name: 'engine', root: 'engine' },
        ],
      }),
    );
    // The demo spec names no projects; tagging it keeps the MRD-5 warning out of the output.
    const tasks = join(dir, 'specrun/specs/demo/tasks.yaml');
    writeFileSync(tasks, `projects: [bro]\n${readFileSync(tasks, 'utf8')}`);
  }

  function writeProjectMap(featuresDir: string, id: string, dependsOn: string[]): void {
    writeFile('src/a.ts', '');
    writeFile(
      `${featuresDir}/README.md`,
      [
        '# Features',
        '',
        '```mermaid',
        'flowchart LR',
        `  ${id.replace(/[/-]/g, '_')}[Feature]`,
        '```',
        '',
        '## Features',
        '',
        '| ID | Title | Summary |',
        '| --- | --- | --- |',
        `| [${id}](${id}.md) | Feature | s |`,
        '',
      ].join('\n'),
    );
    writeFile(
      `${featuresDir}/${id}.md`,
      [
        '---',
        `id: ${id}`,
        'title: Feature',
        'status: draft',
        `depends_on: [${dependsOn.join(', ')}]`,
        'code: [src/a.ts]',
        'keywords: [class editor, inspector, selection]',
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

  /** MRD-10: each project's CLAUDE.md imports its index. */
  function writeClaudeImports(...roots: string[]): void {
    for (const root of roots) writeFile(`${root}/CLAUDE.md`, '# Project\n\n@specrun/INDEX.md\n');
  }

  it('groups the output by project, then ADRs and the root index', async () => {
    writeProjectConfig();
    writeProjectMap('tools/bro/specrun/features', 'editor/classes', []);
    writeProjectMap('tools/simulator/specrun/features', 'export/api', ['engine:combat/resolve']);
    writeClaudeImports('tools/bro', 'tools/simulator');
    writeAdr();
    writeIndexes(dir, loadConfig(dir));
    expect(await check()).toBe(
      [
        'bro       features ok · index ok',
        'simulator features: 1 error · index ok',
        '  tools/simulator/specrun/features/export/api.md',
        '    depends_on: unknown feature "engine:combat/resolve"',
        'engine    no feature map (skipped)',
        'ADRs      ok',
        'root index ok',
        '1 errors, 0 warnings',
        '',
      ].join('\n'),
    );
    expect(process.exitCode).toBe(1);
  });

  it('lists warnings in a repo group and exits 0', async () => {
    writeProjectConfig();
    writeProjectMap('tools/bro/specrun/features', 'editor/classes', []);
    writeFile('specrun/features/README.md', '# Features\n');
    writeClaudeImports('tools/bro');
    writeIndexes(dir, loadConfig(dir));
    expect(await check()).toBe(
      [
        'bro       features ok · index ok',
        'simulator no feature map (skipped)',
        'engine    no feature map (skipped)',
        'repo      1 warning',
        '  specrun/features/README.md',
        '    warning: root feature map is ignored because projects are configured — move it into a project',
        'ADRs      no specrun/adr/ (skipped)',
        'root index ok',
        '0 errors, 1 warnings',
        '',
      ].join('\n'),
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('closes a clean project-mode repo with the OK line', async () => {
    writeProjectConfig();
    writeProjectMap('tools/bro/specrun/features', 'editor/classes', []);
    writeClaudeImports('tools/bro');
    writeIndexes(dir, loadConfig(dir));
    expect((await check()).split('\n').slice(-2)[0]).toBe(
      'OK — 1 features, 0 ADRs, index up to date',
    );
  });

  it('prints the project-mode nothing-there line', async () => {
    writeProjectConfig();
    expect(await check()).toBe(
      'No feature maps or ADRs (no project has a feature folder and specrun/adr/ does not exist)\n',
    );
  });
});
