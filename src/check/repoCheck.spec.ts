import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTempRepo } from '../../test/fixtures/specRepo.js';
import { ConfigSchema } from '../config/configSchema.js';
import { indexPaths, writeIndexes } from '../index/syncIndex.js';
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
    writeIndexes(dir, config);
    const result = runRepoCheck(dir, config);
    expect(result).toEqual({ problems: [], features: 1, adrs: 0 });
  });

  it('checks ADRs without a map', () => {
    writeAdr();
    writeIndexes(dir, config);
    const result = runRepoCheck(dir, config);
    expect(result).toEqual({ problems: [], features: 0, adrs: 1 });
  });

  it('checks both', () => {
    writeMap();
    writeAdr();
    writeIndexes(dir, config);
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
    writeIndexes(dir, config);
    writeAdr();
    expect(runRepoCheck(dir, config)?.problems).toEqual([
      { path: config.indexFile, message: 'index is stale — run specrun index', level: 'error' },
    ]);
  });
});

describe('runRepoCheck in project mode', () => {
  const projectConfig = ConfigSchema.parse({
    verify: [{ name: 'ok', command: 'true' }],
    projects: [
      { name: 'bro', root: 'tools/bro' },
      { name: 'simulator', root: 'tools/simulator' },
      { name: 'engine', root: 'engine' },
    ],
  });
  const broMap = 'tools/bro/specrun/features';
  const simulatorMap = 'tools/simulator/specrun/features';

  function writeProjectMap(featuresDir: string, id: string, dependsOn: string[] = []): void {
    const node = id.replace(/[/-]/g, '_');
    write('src/a.ts', '');
    write(
      `${featuresDir}/README.md`,
      [
        '# Features',
        '',
        '```mermaid',
        'flowchart LR',
        `  ${node}[Feature]`,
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
    write(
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

  function writeSpec(name: string, features: string[], projects: string[] = ['bro']): void {
    const base = `${projectConfig.specsDir}/${name}`;
    write(
      `${base}/tasks.yaml`,
      [
        'title: Class editor export',
        ...(projects.length > 0 ? [`projects: [${projects.join(', ')}]`] : []),
        'tasks:',
        '  - id: CE-1',
        '    title: Export classes',
        '    phase: 1',
        '    needs: []',
        '    model: default',
        '    size: S',
        `    features: [${features.map((f) => `"${f}"`).join(', ')}]`,
        '',
      ].join('\n'),
    );
    write(`${base}/tasks/CE-1.md`, '# CE-1\n');
  }

  /** Feature problems only: the index and CLAUDE.md import checks have their own cases. */
  function problemsOf(): string[] {
    const result = runRepoCheck(dir, projectConfig);
    const indexes = indexPaths(projectConfig);
    return (result?.problems ?? [])
      .filter((p) => !indexes.includes(p.path) && !p.path.endsWith('CLAUDE.md'))
      .map((p) => `${p.level}|${p.path}|${p.message}`);
  }

  it('returns null without project maps, ADRs and root map', () => {
    expect(runRepoCheck(dir, projectConfig)).toBeNull();
  });

  it('accepts a valid cross-project depends_on and skips a project without a folder', () => {
    writeProjectMap(broMap, 'editor/classes');
    writeProjectMap(simulatorMap, 'export/api', ['bro:editor/classes']);
    const result = runRepoCheck(dir, projectConfig);
    expect(problemsOf()).toEqual([]);
    expect(result?.features).toBe(2);
    expect(result?.groups?.map((g) => [g.label, g.parts.map((p) => p.status)])).toEqual([
      ['bro', ['checked', 'checked']],
      ['simulator', ['checked', 'checked']],
      ['engine', ['skipped']],
      ['ADRs', ['skipped']],
      ['root index', ['checked']],
    ]);
  });

  it('accepts a local depends_on within the same map', () => {
    writeProjectMap(broMap, 'editor/classes', ['editor/classes']);
    expect(problemsOf()).toEqual([]);
  });

  it('fails an unknown cross-project feature and an unknown project prefix', () => {
    writeProjectMap(broMap, 'editor/classes', ['bro:editor/missing']);
    writeProjectMap(simulatorMap, 'export/api', ['engine:combat/resolve', 'tools:export/api']);
    expect(problemsOf()).toEqual([
      `error|${broMap}/editor/classes.md|depends_on: unknown feature "bro:editor/missing"`,
      `error|${simulatorMap}/export/api.md|depends_on: unknown feature "engine:combat/resolve"`,
      `error|${simulatorMap}/export/api.md|depends_on: unknown project "tools" in "tools:export/api"`,
    ]);
  });

  it('checks qualified task features against their project map', () => {
    writeProjectMap(broMap, 'editor/classes');
    writeSpec('class-export', ['bro:editor/classes', 'bro:editor/missing']);
    const tasks = `${projectConfig.specsDir}/class-export/tasks.yaml`;
    expect(problemsOf()).toEqual([
      `error|${tasks}|task CE-1: unknown feature "bro:editor/missing"`,
    ]);
    expect(runRepoCheck(dir, projectConfig)?.groups?.[0]?.parts.slice(0, 1)).toEqual([
      {
        name: 'features',
        status: 'checked',
        problems: [
          {
            path: tasks,
            message: 'task CE-1: unknown feature "bro:editor/missing"',
            level: 'error',
          },
        ],
      },
    ]);
  });

  it('fails unqualified task features, unknown prefixes and features of a project without a map', () => {
    writeProjectMap(broMap, 'editor/classes');
    writeSpec('class-export', ['editor/classes', 'tools:export/api', 'engine:combat/resolve'], []);
    const tasks = `${projectConfig.specsDir}/class-export/tasks.yaml`;
    expect(problemsOf()).toEqual([
      `warning|${tasks}|no projects — every project's verify steps run`,
      `error|${tasks}|task CE-1: feature "editor/classes" must be qualified as <project>:<area>/<name>`,
      `error|${tasks}|task CE-1: unknown project "tools" in "tools:export/api"`,
      `error|${tasks}|task CE-1: unknown feature "engine:combat/resolve"`,
    ]);
    expect(runRepoCheck(dir, projectConfig)?.groups?.map((g) => g.label)).toEqual([
      'bro',
      'simulator',
      'engine',
      'repo',
      'ADRs',
      'root index',
    ]);
  });

  it('warns about an ignored root feature map and does not read it', () => {
    writeMap();
    writeProjectMap(broMap, 'editor/classes');
    const result = runRepoCheck(dir, projectConfig);
    expect(problemsOf()).toEqual([
      `warning|${projectConfig.featuresDir}/README.md|root feature map is ignored because projects are configured — move it into a project`,
    ]);
    expect(result?.features).toBe(1);
  });
  function writeTaggedAdr(id: string, projects: string[]): void {
    write(
      `${projectConfig.adrDir}/${id}.md`,
      [
        '---',
        `id: ${id}`,
        'title: Class export writes one JSON file per class',
        'status: accepted',
        'date: 2026-11-01',
        'keywords: [class export, json, file layout]',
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

  function indexProblemsOf(): string[] {
    return (runRepoCheck(dir, projectConfig)?.problems ?? [])
      .filter((p) => indexPaths(projectConfig).includes(p.path) || p.path.endsWith('CLAUDE.md'))
      .map((p) => `${p.level}|${p.path}|${p.message}`);
  }

  it('reports a stale project index as an error in the project group', () => {
    writeProjectMap(broMap, 'editor/classes');
    write('tools/bro/CLAUDE.md', '# Bro\n\n@specrun/INDEX.md\n');
    writeIndexes(dir, projectConfig);
    writeTaggedAdr('class-export-json', ['bro']);
    expect(indexProblemsOf()).toEqual([
      'error|tools/bro/specrun/INDEX.md|index is stale — run specrun index',
    ]);
    const bro = runRepoCheck(dir, projectConfig)?.groups?.[0];
    expect(bro?.parts[1]).toEqual({
      name: 'index',
      status: 'checked',
      problems: [
        {
          path: 'tools/bro/specrun/INDEX.md',
          message: 'index is stale — run specrun index',
          level: 'error',
        },
      ],
    });
  });

  it('warns about a missing project index and a missing CLAUDE.md import', () => {
    writeProjectMap(broMap, 'editor/classes');
    expect(indexProblemsOf()).toEqual([
      'warning|tools/bro/specrun/INDEX.md|index file is missing — run specrun index',
      'warning|tools/bro/CLAUDE.md|does not import the project index — add "@specrun/INDEX.md"',
      `warning|${projectConfig.indexFile}|index file is missing — run specrun index`,
    ]);
  });

  it('names the import relative to the project root for a custom indexFile', () => {
    const custom = ConfigSchema.parse({
      verify: [{ name: 'ok', command: 'true' }],
      projects: [{ name: 'bro', root: 'tools/bro', indexFile: 'tools/bro/docs/INDEX.md' }],
    });
    writeProjectMap(broMap, 'editor/classes');
    write('tools/bro/CLAUDE.md', '# Bro\n\n@specrun/INDEX.md\n');
    writeIndexes(dir, custom);
    expect(runRepoCheck(dir, custom)?.problems).toEqual([
      {
        path: 'tools/bro/CLAUDE.md',
        message: 'does not import the project index — add "@docs/INDEX.md"',
        level: 'warning',
      },
    ]);
  });

  it('accepts a CLAUDE.md that imports the project index', () => {
    writeProjectMap(broMap, 'editor/classes');
    write('tools/bro/CLAUDE.md', '# Bro\n\nProject notes @specrun/INDEX.md\n');
    writeIndexes(dir, projectConfig);
    expect(indexProblemsOf()).toEqual([]);
  });

  it('indexes a project with only tagged ADRs and checks ADR project names', () => {
    writeTaggedAdr('class-export-json', ['engine']);
    writeTaggedAdr('replay-format', ['tools']);
    write('engine/CLAUDE.md', '@specrun/INDEX.md\n');
    writeIndexes(dir, projectConfig);
    const result = runRepoCheck(dir, projectConfig);
    expect(result?.problems).toEqual([
      {
        path: `${projectConfig.adrDir}/replay-format.md`,
        message: 'projects: unknown project "tools"',
        level: 'error',
      },
    ]);
    expect(result?.groups?.map((g) => [g.label, g.parts.map((p) => p.name)])).toEqual([
      ['bro', ['features']],
      ['simulator', ['features']],
      ['engine', ['features', 'index']],
      ['ADRs', [null]],
      ['root index', [null]],
    ]);
  });
});

describe('runRepoCheck in single-map mode', () => {
  it('fails qualified ids in depends_on and task features', () => {
    writeMap();
    const doc = `${config.featuresDir}/board/turns.md`;
    write(
      doc,
      readFileSync(join(dir, doc), 'utf8').replace(
        'status: draft',
        'status: draft\ndepends_on: ["bro:board/turns"]',
      ),
    );
    write(
      `${config.specsDir}/turn-timer/tasks.yaml`,
      [
        'title: Turn timer',
        'tasks:',
        '  - id: TT-1',
        '    title: Add the timer',
        '    phase: 1',
        '    needs: []',
        '    model: default',
        '    size: S',
        '    features: ["bro:board/turns"]',
        '',
      ].join('\n'),
    );
    write(`${config.specsDir}/turn-timer/tasks/TT-1.md`, '# TT-1\n');
    writeIndexes(dir, config);
    expect(runRepoCheck(dir, config)?.problems.map((p) => `${p.path}|${p.message}`)).toEqual([
      `${doc}|depends_on: feature "bro:board/turns" is qualified, but no projects are configured in specrun.config.json`,
      `${config.specsDir}/turn-timer/tasks.yaml|task TT-1: feature "bro:board/turns" is qualified, but no projects are configured in specrun.config.json`,
    ]);
  });
});
