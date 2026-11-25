import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand, type ProcessRunner, type RunResult } from '../process/run.js';
import { isSelfHosted, worktreeBuildValidator } from './selfHosted.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-self-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeCheckout(name: string): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
  mkdirSync(join(dir, 'src', 'config'), { recursive: true });
  writeFileSync(join(dir, 'src', 'config', 'loadConfig.ts'), '');
  mkdirSync(join(dir, 'node_modules', 'tsx'), { recursive: true });
}

const printing = (stdout: string, code = 0): ProcessRunner =>
  vi.fn((): Promise<RunResult> => Promise.resolve({ code, stdout, stderr: '', durationMs: 1 }));

describe('isSelfHosted', () => {
  it('recognises a checkout of the same package with its loader and tsx', () => {
    writeCheckout('@rebel-industry/specrun');
    expect(isSelfHosted(dir, '@rebel-industry/specrun')).toBe(true);
  });

  it('rejects another package, a missing loader or a missing tsx', () => {
    writeCheckout('harbor-billing');
    expect(isSelfHosted(dir, '@rebel-industry/specrun')).toBe(false);
    writeCheckout('@rebel-industry/specrun');
    rmSync(join(dir, 'node_modules', 'tsx'), { recursive: true });
    expect(isSelfHosted(dir, '@rebel-industry/specrun')).toBe(false);
    expect(isSelfHosted(join(dir, 'missing'), '@rebel-industry/specrun')).toBe(false);
  });
});

describe('worktreeBuildValidator', () => {
  it('runs nothing outside a checkout of specrun', async () => {
    const run = printing('{"ok":true}');
    expect(await worktreeBuildValidator(run, () => false)(dir)).toEqual({ kind: 'unavailable' });
    expect(run).not.toHaveBeenCalled();
  });

  it('reads the verdict from the last line the worktree build prints', async () => {
    const valid = worktreeBuildValidator(printing('warming up\n{"ok":true}\n'), () => true);
    expect(await valid(dir)).toEqual({ kind: 'valid' });
    const problems = ['specrun.config.json is invalid', 'verify: Too small'];
    const invalid = worktreeBuildValidator(
      printing(JSON.stringify({ ok: false, problems })),
      () => true,
    );
    expect(await invalid(dir)).toEqual({ kind: 'invalid', problems });
  });

  it('falls back to the running build when the worktree build fails or prints nonsense', async () => {
    for (const run of [printing('', 1), printing('Cannot find module'), printing('{"ok":1}')]) {
      expect(await worktreeBuildValidator(run, () => true)(dir)).toEqual({ kind: 'unavailable' });
    }
  });

  it("validates this repo's config with its own sources", async () => {
    const repo = resolve(import.meta.dirname, '..', '..');
    expect(await worktreeBuildValidator(runCommand)(repo)).toEqual({ kind: 'valid' });
  }, 30_000);
});
