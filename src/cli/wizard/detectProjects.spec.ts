import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectCandidates, proposeSteps } from './detectProjects.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (file: string, text = ''): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};

describe('detectCandidates', () => {
  it('finds folders at depth 1 and 2 with the project file label', () => {
    put('web/package.json', '{}');
    put('game/combat-engine/CombatEngine.sln');
    put('services/billing/go.mod');
    put('a/b/c/package.json', '{}');
    expect(detectCandidates(dir, [])).toEqual([
      { root: 'game/combat-engine', file: 'CombatEngine.sln' },
      { root: 'services/billing', file: 'go.mod' },
      { root: 'web', file: 'package.json' },
    ]);
  });

  it('skips hidden folders, node_modules and existing project roots', () => {
    put('.cache/package.json', '{}');
    put('web/node_modules/left-pad/package.json', '{}');
    put('web/package.json', '{}');
    put('tools/bro/Cargo.toml');
    expect(detectCandidates(dir, ['tools/bro'])).toEqual([{ root: 'web', file: 'package.json' }]);
  });
});

describe('proposeSteps', () => {
  it('proposes the check script with the package manager of the folder lockfile', () => {
    put('web/package.json', JSON.stringify({ scripts: { check: 'x', test: 'y' } }));
    put('web/pnpm-lock.yaml');
    expect(proposeSteps(dir, 'web')).toEqual([
      { script: 'check', command: 'cd web && pnpm run check' },
    ]);
  });

  it('falls back to typecheck, lint and test with npm', () => {
    put('web/package.json', JSON.stringify({ scripts: { test: 'y', build: 'z', lint: 'l' } }));
    expect(proposeSteps(dir, 'web').map((p) => p.command)).toEqual([
      'cd web && npm run lint',
      'cd web && npm run test',
    ]);
  });

  it('proposes dotnet test for a solution', () => {
    put('game/engine/CombatEngine.sln');
    expect(proposeSteps(dir, 'game/engine')).toEqual([
      { script: 'test', command: 'cd game/engine && dotnet test CombatEngine.sln' },
    ]);
  });
});
