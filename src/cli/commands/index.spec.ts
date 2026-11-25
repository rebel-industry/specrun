import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { captureDeps, makeTempRepo, writeDemoSpec } from '../../../test/fixtures/specRepo.js';
import { createProgram } from '../program.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  writeDemoSpec(dir);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function run(): Promise<string> {
  const deps = captureDeps(dir);
  await createProgram(deps).parseAsync(['index'], { from: 'user' });
  return deps.out.join('');
}

describe('specrun index', () => {
  it('says so when there is nothing to index', async () => {
    expect(await run()).toBe(
      'Nothing to index (specrun/features/ and specrun/adr/ do not exist)\n',
    );
  });

  it('reports updated, then unchanged', async () => {
    mkdirSync(join(dir, 'specrun/features'), { recursive: true });
    writeFileSync(
      join(dir, 'specrun/features/README.md'),
      '# Features\n\n## Features\n\n| ID | Title | Summary |\n| --- | --- | --- |\n| a/b | B | s |\n',
    );
    expect(await run()).toBe('specrun/INDEX.md: 1 features, 0 decisions (updated)\n');
    expect(await run()).toBe('specrun/INDEX.md: 1 features, 0 decisions (unchanged)\n');
  });

  it('prints one line per written index in project mode', async () => {
    writeFileSync(
      join(dir, 'specrun.config.json'),
      JSON.stringify({
        verify: [{ name: 'ok', command: 'true' }],
        projects: [
          { name: 'bro', root: 'tools/bro' },
          { name: 'engine', root: 'engine' },
        ],
      }),
    );
    mkdirSync(join(dir, 'tools/bro/specrun/features'), { recursive: true });
    writeFileSync(
      join(dir, 'tools/bro/specrun/features/README.md'),
      '# Features\n\n## Features\n\n| ID | Title | Summary |\n| --- | --- | --- |\n| editor/classes | Class editor | Edit unit classes |\n',
    );
    expect(await run()).toBe(
      [
        'tools/bro/specrun/INDEX.md: 1 features, 0 decisions (updated)',
        'specrun/INDEX.md: 2 projects, 0 decisions (updated)',
        '',
      ].join('\n'),
    );
  });
});
