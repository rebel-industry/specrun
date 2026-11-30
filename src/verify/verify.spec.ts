import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCommand, type ProcessRunner } from '../process/run.js';
import type { Lock } from '../runner/lock.js';
import { finalVerifySteps, runVerify, summarizeFailure, verifySteps } from './verify.js';

let dir: string;
let logFile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  logFile = join(dir, 'logs', 'verify.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const verify = (steps: { name: string; command: string }[]) =>
  runVerify({ steps, cwd: dir, logFile, run: runCommand });

describe('runVerify', () => {
  it('passes when all steps are green', async () => {
    const result = await verify([
      { name: 'a', command: 'echo hello' },
      { name: 'b', command: 'echo world' },
    ]);
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.name)).toEqual(['a', 'b']);
    expect(result.summary).toBe('');
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('===== a =====\nhello\n');
    expect(log).toContain('===== b =====\nworld\n');
  });

  it('reports each finished step with the one that runs next', async () => {
    const seen: string[] = [];
    await runVerify({
      steps: [
        { name: 'a', command: 'true' },
        { name: 'b', command: 'true' },
        { name: 'c', command: 'exit 1' },
        { name: 'd', command: 'true' },
      ],
      cwd: dir,
      logFile,
      run: runCommand,
      onStep: (finished, next) => void seen.push(`${finished.name} ${finished.ok} → ${next}`),
    });
    expect(seen).toEqual(['a true → b', 'b true → c', 'c false → null']);
  });

  it('reruns a red step once; green the second time is ok and the next step runs', async () => {
    const flag = join(dir, 'seen');
    const result = await verify([
      {
        name: 'flaky',
        command: `if [ -f "${flag}" ]; then echo second; else touch "${flag}"; echo first; exit 1; fi`,
      },
      { name: 'next', command: 'echo after' },
    ]);
    expect(result.ok).toBe(true);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]).toMatchObject({ name: 'flaky', ok: true, rerun: true });
    expect(result.steps[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.durationMs).toBe(result.steps.reduce((sum, s) => sum + s.durationMs, 0));
    expect(result.steps[1]).not.toHaveProperty('rerun');
    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('===== flaky =====\nfirst\n');
    expect(log).toContain('===== flaky (rerun) =====\nsecond\n');
    expect(log).toContain('===== next =====\nafter\n');
  });

  it('is red when the rerun fails too, with the summary of the second run', async () => {
    const result = await verify([
      { name: 'tests', command: 'echo "Error: boom"; exit 1' },
      { name: 'never', command: 'echo never' },
    ]);
    expect(result.ok).toBe(false);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ ok: false, rerun: true });
    expect(result.summary).toContain('boom');
    expect(readFileSync(logFile, 'utf8')).toContain('===== tests (rerun) =====');
  });

  it('stops at the first red step and summarizes it', async () => {
    const result = await verify([
      { name: 'types', command: "echo 'src/x.ts(1,2): error TS2322: bad'; exit 1" },
      { name: 'tests', command: 'echo never' },
    ]);
    expect(result.ok).toBe(false);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ name: 'types', ok: false });
    expect(result.summary).toContain('types');
    expect(result.summary).toContain('error TS2322');
    expect(result.summary).toContain(logFile);
    expect(readFileSync(logFile, 'utf8')).not.toContain('never');
  });

  describe('with a lock (CTD-10)', () => {
    /** Records the lock's life next to the steps that ran while it was held. */
    function recordingLock(events: string[]): () => Promise<Lock> {
      return () => {
        events.push('acquire');
        return Promise.resolve({ release: () => void events.push('release') });
      };
    }

    const recordingRunner =
      (events: string[], code: number): ProcessRunner =>
      (_command, args) => {
        events.push(`step ${args.join(' ')}`);
        return Promise.resolve({ code, stdout: '', stderr: '', durationMs: 5 });
      };

    it('holds it around every step and releases it after green', async () => {
      const events: string[] = [];
      const result = await runVerify({
        steps: [
          { name: 'types', command: 'tsc' },
          { name: 'tests', command: 'vitest' },
        ],
        cwd: dir,
        logFile,
        run: recordingRunner(events, 0),
        lock: recordingLock(events),
      });
      expect(result.ok).toBe(true);
      expect(events).toEqual(['acquire', 'step -c tsc', 'step -c vitest', 'release']);
    });

    it('releases it after red, the rerun included', async () => {
      const events: string[] = [];
      const result = await runVerify({
        steps: [{ name: 'tests', command: 'vitest' }],
        cwd: dir,
        logFile,
        run: recordingRunner(events, 1),
        lock: recordingLock(events),
      });
      expect(result.ok).toBe(false);
      expect(events).toEqual(['acquire', 'step -c vitest', 'step -c vitest', 'release']);
    });

    it('releases it when the runner throws', async () => {
      const events: string[] = [];
      const failing: ProcessRunner = () => Promise.reject(new Error('spawn sh ENOENT'));
      await expect(
        runVerify({
          steps: [{ name: 'tests', command: 'vitest' }],
          cwd: dir,
          logFile,
          run: failing,
          lock: recordingLock(events),
        }),
      ).rejects.toThrow('spawn sh ENOENT');
      expect(events).toEqual(['acquire', 'release']);
    });
  });
});

describe('summarizeFailure', () => {
  it('extracts vitest failure lines', () => {
    const output = [
      'noise line',
      ' FAIL  src/a.spec.ts > thing works',
      'AssertionError: expected 1 to be 2',
      '- Expected',
      '+ Received',
      ' ❯ src/a.spec.ts:10:5',
      'more noise',
    ].join('\n');
    const summary = summarizeFailure('test', output);
    expect(summary).toContain('FAIL  src/a.spec.ts');
    expect(summary).toContain('AssertionError');
    expect(summary).toContain('+ Received');
    expect(summary).toContain('❯ src/a.spec.ts:10:5');
    expect(summary).not.toContain('noise');
  });

  it('extracts eslint errors with their file, without warnings', () => {
    const output = [
      '> nx run app:lint',
      '/repo/src/a.ts',
      '  3:1  warning  Unused directive  eslint-comments/no-unused-disable',
      '/repo/src/b.ts',
      '  12:5  error  Unexpected any  @typescript-eslint/no-explicit-any',
      '  20:1  error  Missing return type  @typescript-eslint/explicit-function-return-type',
      '✖ 3 problems (2 errors, 1 warning)',
    ].join('\n');
    const summary = summarizeFailure('lint', output);
    expect(summary).toBe(
      [
        'Step "lint" failed:',
        '/repo/src/b.ts',
        '  12:5  error  Unexpected any  @typescript-eslint/no-explicit-any',
        '  20:1  error  Missing return type  @typescript-eslint/explicit-function-return-type',
      ].join('\n'),
    );
  });

  it('keeps eslint errors next to test failures', () => {
    const output = [
      '/repo/src/b.ts',
      '  12:5  error  Unexpected any  @typescript-eslint/no-explicit-any',
      ' FAIL  src/a.spec.ts > thing works',
    ].join('\n');
    const summary = summarizeFailure('check', output);
    expect(summary).toContain('/repo/src/b.ts');
    expect(summary).toContain('12:5  error');
    expect(summary).toContain('FAIL  src/a.spec.ts');
  });

  it('falls back to the last 40 lines', () => {
    const output = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
    const summary = summarizeFailure('lint', output);
    expect(summary).toContain('line 100');
    expect(summary).toContain('line 61');
    expect(summary).not.toContain('line 60\n');
  });

  it('caps the summary at 80 lines', () => {
    const output = Array.from({ length: 200 }, (_, i) => `error TS${1000 + i}: x`).join('\n');
    expect(summarizeFailure('tsc', output).split('\n').length).toBeLessThanOrEqual(79);
  });
});

describe('verifySteps', () => {
  const config = {
    verify: [{ name: 'fast', command: 'true' }],
    verifyFinal: [{ name: 'all', command: 'true' }],
  };

  it('adds the verifyFinal steps only for a final verify', () => {
    expect(verifySteps(config, { task: null, final: 'skip' }).map((s) => s.name)).toEqual(['fast']);
    expect(verifySteps(config, { task: null, final: null }).map((s) => s.name)).toEqual([
      'fast',
      'all',
    ]);
  });

  describe('scoped to projects (MRD-7)', () => {
    const scoped = {
      verify: [
        { name: 'web-lint', command: 'npm run lint -w web', projects: ['web'] },
        { name: 'typecheck', command: 'npm run typecheck' },
        { name: 'api-test', command: 'npm test -w api', projects: ['api'] },
        { name: 'shared-test', command: 'npm test -w shared', projects: ['api', 'web'] },
      ],
      verifyFinal: [
        { name: 'web-e2e', command: 'npm run e2e -w web', projects: ['web'] },
        { name: 'api-e2e', command: 'npm run e2e -w api', projects: ['api'] },
        { name: 'audit', command: 'npm audit' },
      ],
    };
    const names = (steps: { name: string }[]): string[] => steps.map((s) => s.name);

    it('runs a step without projects always and one with projects only on intersection', () => {
      expect(names(verifySteps(scoped, { task: ['api'], final: 'skip' }))).toEqual([
        'typecheck',
        'api-test',
        'shared-test',
      ]);
      expect(names(verifySteps(scoped, { task: ['billing'], final: 'skip' }))).toEqual([
        'typecheck',
      ]);
    });

    it('runs every step for null, in config order', () => {
      expect(names(verifySteps(scoped, { task: null, final: null }))).toEqual([
        'web-lint',
        'typecheck',
        'api-test',
        'shared-test',
        'web-e2e',
        'api-e2e',
        'audit',
      ]);
    });

    it('filters verifyFinal by its own scope', () => {
      expect(names(verifySteps(scoped, { task: ['web'], final: ['api'] }))).toEqual([
        'web-lint',
        'typecheck',
        'shared-test',
        'api-e2e',
        'audit',
      ]);
      expect(names(verifySteps(scoped, { task: ['web'], final: null }))).toEqual([
        'web-lint',
        'typecheck',
        'shared-test',
        'web-e2e',
        'api-e2e',
        'audit',
      ]);
    });

    it('scopes both lists alike for a final verify', () => {
      expect(names(finalVerifySteps(scoped, ['web']))).toEqual([
        'web-lint',
        'typecheck',
        'shared-test',
        'web-e2e',
        'audit',
      ]);
    });
  });
});
