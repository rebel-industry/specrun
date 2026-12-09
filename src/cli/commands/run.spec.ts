import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { stringify } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { captureDeps, makeTempRepo, writeDemoSpec } from '../../../test/fixtures/specRepo.js';
import { blockedTask, doneTask } from '../../../test/fixtures/taskEvents.js';
import { SpecrunError } from '../../errors.js';
import type { ImproveRunOptions, ImproveRunResult } from '../../runner/improveRun.js';
import { nullReporter } from '../../runner/reporter.js';
import type { RunAllOptions } from '../../runner/runAll.js';
import type { RunResult, RunSpecDeps, RunSpecOptions } from '../../runner/runSpec.js';
import type { SessionDriver, SessionDriverDeps } from '../../session/sessionDriver.js';
import { register, type RunCommandOverrides, type SignalHandlers } from './run.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  writeDemoSpec(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function runCli(
  args: string[],
  result: RunResult | ((deps: RunSpecDeps) => Promise<RunResult>),
  extra: RunCommandOverrides = {},
  cliDeps = captureDeps(dir),
): Promise<{ options: RunSpecOptions; deps: RunSpecDeps; exit: number[]; err: string[] }> {
  const captured: { options?: RunSpecOptions; deps?: RunSpecDeps } = {};
  const exit: number[] = [];
  const program = new Command('specrun');
  register(program, cliDeps, {
    isTTY: false,
    chime: () => Promise.resolve('key'),
    ...extra,
    runSpec: (options, deps) => {
      captured.options = options;
      captured.deps = deps;
      return typeof result === 'function' ? result(deps) : Promise.resolve(result);
    },
    setExitCode: (code) => void exit.push(code),
    onSignal: () => () => undefined,
    keepAwake: false,
  });
  await program.parseAsync(['node', 'specrun', 'run', ...args]);
  if (captured.options === undefined || captured.deps === undefined) throw new Error('not called');
  return { options: captured.options, deps: captured.deps, exit, err: cliDeps.err };
}

function fakeInk(
  calls: string[],
  err: readonly string[] = [],
): NonNullable<RunCommandOverrides['createInkReporter']> {
  return () => {
    calls.push('mount');
    return {
      reporter: { ...nullReporter, log: (_level, message) => void calls.push(`log ${message}`) },
      unmount: () => {
        calls.push(`unmount (${err.length} errors printed)`);
        return Promise.resolve();
      },
    };
  };
}

describe('specrun run', () => {
  it('maps flags to runSpec options and sets the exit code', async () => {
    const { options, deps, exit } = await runCli(
      [
        'demo',
        '--task',
        'D-1',
        '--retry-blocked',
        '--base',
        'develop',
        '--model',
        'opus',
        '--no-ui',
      ],
      { exitCode: 75, reason: 'paused-weekly' },
    );
    expect(options).toEqual({
      spec: 'demo',
      base: 'develop',
      taskFilter: 'D-1',
      retryBlocked: true,
      workspace: 'own',
      modelOverride: 'opus',
    });
    expect(deps.repoRoot).toBe(dir);
    expect(exit).toEqual([75]);
  });

  function writeGlobal(config: unknown): void {
    const home = captureDeps(dir).homedir();
    mkdirSync(join(home, '.specrun'), { recursive: true });
    writeFileSync(join(home, '.specrun', 'config.json'), JSON.stringify(config));
  }
  const twoAccounts = {
    accounts: [
      { name: 'f', token: { env: 'LOREM_TOKEN' }, limits: { sessionMinLeft: 30 } },
      { name: 's' },
    ],
  };
  const withToken = (): ReturnType<typeof captureDeps> => {
    const cliDeps = captureDeps(dir);
    cliDeps.env = { LOREM_TOKEN: 'lorem-token' };
    return cliDeps;
  };
  const done: RunResult = { exitCode: 0, reason: 'done' };

  /** The deps of the run's session driver (DSD-12); runSpec is faked, so it never drives. */
  async function driverOf(args: string[], cliDeps = captureDeps(dir)): Promise<SessionDriverDeps> {
    const created: SessionDriverDeps[] = [];
    const createSessionDriver = (driverDeps: SessionDriverDeps): SessionDriver => {
      created.push(driverDeps);
      return { drive: () => Promise.reject(new Error('started a session')) };
    };
    await runCli(args, done, { createSessionDriver }, cliDeps);
    const [driverDeps] = created;
    if (driverDeps === undefined) throw new Error('no driver created');
    return driverDeps;
  }

  it('passes --burn on', async () => {
    expect((await driverOf(['demo', '-b'])).burn).toBe(true);
    expect((await driverOf(['demo'])).burn).toBe(false);
  });

  it('hands every configured account to the session driver, in order', async () => {
    writeGlobal(twoAccounts);
    const { accounts } = await driverOf(['demo'], withToken());
    expect(accounts.map((a) => a.name)).toEqual(['f', 's']);
    expect(accounts[0].limits.sessionMinLeft).toBe(30);
    expect(accounts[0].env?.['CLAUDE_CODE_OAUTH_TOKEN']).toBe('lorem-token');
    expect(accounts[1]?.env).toBeNull();
  });

  it('--account pins one account', async () => {
    writeGlobal(twoAccounts);
    const { accounts } = await driverOf(['demo', '--account', 'f'], withToken());
    expect(accounts.map((a) => a.name)).toEqual(['f']);
  });

  it('rejects an unknown --account before running', async () => {
    writeGlobal(twoAccounts);
    // runCli would throw 'not called' if the action got as far as runSpec.
    const run = runCli(['demo', '--account', 'nope'], done, {}, withToken());
    await expect(run).rejects.toMatchObject({ code: 'account-unknown' });
  });

  it('fails on a missing token variable before running', async () => {
    writeGlobal(twoAccounts);
    await expect(runCli(['demo'], done)).rejects.toMatchObject({ code: 'account-token' });
  });

  it('warns about unknown limits.accounts names', async () => {
    writeGlobal(twoAccounts);
    writeFileSync(
      join(dir, 'specrun.config.json'),
      JSON.stringify({
        verify: [{ name: 'ok', command: 'true' }],
        limits: { accounts: { ghost: { sessionMinLeft: 5 } } },
      }),
    );
    const { err } = await runCli(['demo'], done, {}, withToken());
    expect(err.join('')).toMatch(/warning: .*ghost/);
  });

  it('uses defaults without flags', async () => {
    const { options, exit } = await runCli(['demo'], { exitCode: 0, reason: 'done' });
    expect(options).toEqual({
      spec: 'demo',
      base: 'HEAD',
      retryBlocked: false,
      workspace: 'own',
    });
    expect(exit).toEqual([0]);
  });

  it('shows the dashboard on a TTY and unmounts it before the final message', async () => {
    const calls: string[] = [];
    const cliDeps = captureDeps(dir);
    const { deps, err } = await runCli(
      ['demo'],
      { exitCode: 1, reason: 'failed', message: 'boom' },
      { isTTY: true, createInkReporter: fakeInk(calls, cliDeps.err) },
      cliDeps,
    );
    deps.reporter.log('info', 'lorem');
    expect(calls).toContain('log lorem');
    // unmount runs again in `finally`; the real reporter makes the second call a no-op.
    expect(calls.slice(0, 2)).toEqual(['mount', 'unmount (0 errors printed)']);
    expect(err).toEqual(['specrun: boom\n']);
  });

  describe('chime', () => {
    const chimes: string[] = [];
    const extra: RunCommandOverrides = {
      isTTY: true,
      createInkReporter: fakeInk([]),
      afterRun: () => Promise.resolve(),
      chime: (outcome) => {
        chimes.push(outcome);
        return Promise.resolve('key');
      },
    };
    // captureDeps' clock reads 10:00 UTC; an empty window keeps the tests independent of the zone.
    const terminal = (): ReturnType<typeof captureDeps> => ({
      ...captureDeps(dir),
      interactive: true,
    });
    const writeConfig = (fields: Record<string, unknown>): void =>
      writeFileSync(
        join(dir, 'specrun.config.json'),
        JSON.stringify({ verify: [{ name: 't', command: 'true' }], ...fields }),
      );
    beforeEach(() => {
      chimes.length = 0;
      writeConfig({ chimeOnFinish: true, chimeSilentBetween: null });
    });

    it('chimes after a run on a terminal, but not after Ctrl+C or without one', async () => {
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, extra, terminal());
      await runCli(
        ['demo', '--no-ui'],
        { exitCode: 75, reason: 'paused-weekly' },
        extra,
        terminal(),
      );
      await runCli(['demo'], { exitCode: 130, reason: 'interrupted' }, extra, terminal());
      await runCli(
        ['demo'],
        { exitCode: 0, reason: 'done' },
        { ...extra, isTTY: false },
        terminal(),
      );
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, extra);
      expect(chimes).toEqual(['success', 'failure']);
    });

    it('lets --chime and --no-chime override chimeOnFinish', async () => {
      await runCli(['demo', '--no-chime'], { exitCode: 0, reason: 'done' }, extra, terminal());
      writeConfig({ chimeSilentBetween: null });
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, extra, terminal());
      await runCli(['demo', '--chime'], { exitCode: 1, reason: 'failed' }, extra, terminal());
      expect(chimes).toEqual(['failure']);
    });

    it('stays silent within chimeSilentBetween', async () => {
      writeConfig({ chimeOnFinish: true, chimeSilentBetween: { from: '00:00', to: '23:59' } });
      const deps = { ...terminal(), now: () => new Date(2026, 0, 1, 12) };
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, extra, deps);
      expect(chimes).toEqual([]);
    });

    it('chimes within chimeSilentBetween when --chime is given', async () => {
      writeConfig({ chimeSilentBetween: { from: '00:00', to: '23:59' } });
      const deps = { ...terminal(), now: () => new Date(2026, 0, 1, 12) };
      await runCli(['demo', '--chime'], { exitCode: 0, reason: 'done' }, extra, deps);
      expect(chimes).toEqual(['success']);
    });

    it('chimes a failure when the run throws, after printing the error', async () => {
      const deps = terminal();
      const { exit } = await runCli(
        ['demo'],
        () => Promise.reject(new SpecrunError('setup-failed', 'Setup command failed')),
        extra,
        deps,
      );
      expect(exit).toEqual([1]);
      expect(deps.err).toEqual(['specrun: Setup command failed\n']);
      expect(chimes).toEqual(['failure']);
      expect(deps.out.join('')).toContain('♪ specrun needs you — press any key to stop the chime');
    });

    it('chimes a failure when the run ends 0 with a task blocked', async () => {
      const blocking = (runDeps: RunSpecDeps): Promise<RunResult> => {
        runDeps.reporter.event({
          v: 1,
          at: '2026-01-01T10:00:00.000Z',
          runId: 'lorem',
          t: 'task.blocked',
          task: 'D-1',
          reason: 'verify failed',
          source: 'verify',
        });
        return Promise.resolve({ exitCode: 0, reason: 'done' });
      };
      const { exit } = await runCli(['demo'], blocking, extra, terminal());
      expect(exit).toEqual([0]);
      expect(chimes).toEqual(['failure']);
    });

    it('prints the hint, notes a timeout and skips the questions after Ctrl+C', async () => {
      writeFileSync(
        join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'),
        doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0),
      );
      const asked: string[] = [];
      const ending = (end: 'timeout' | 'interrupt'): RunCommandOverrides => ({
        ...extra,
        chime: () => Promise.resolve(end),
        afterRun: () => {
          asked.push(end);
          return Promise.resolve();
        },
      });
      const deps = terminal();
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, ending('timeout'), deps);
      await runCli(['demo'], { exitCode: 0, reason: 'done' }, ending('interrupt'), deps);
      expect(asked).toEqual(['timeout']);
      expect(deps.out.join('')).toContain(
        '♪ specrun finished — press any key to stop the chime\nchime stopped after 30 min\n',
      );
    });
  });

  it('prints log lines with --no-ui or without a TTY', async () => {
    for (const [args, isTTY] of [
      [['demo', '--no-ui'], true],
      [['demo'], false],
    ] as const) {
      const calls: string[] = [];
      const { deps } = await runCli(
        [...args],
        { exitCode: 0, reason: 'done' },
        { isTTY, createInkReporter: fakeInk(calls) },
      );
      expect(calls).toEqual([]);
      deps.reporter.log('info', 'lorem');
      expect(calls).toEqual([]);
    }
  });

  it('asks to stop on the first SIGINT, aborts on the second and on SIGTERM', async () => {
    const seen: string[] = [];
    for (const signals of [['interrupt', 'interrupt'], ['terminate']] as const) {
      let handlers: SignalHandlers | null = null;
      const program = new Command('specrun');
      register(program, captureDeps(dir), {
        isTTY: false,
        keepAwake: false,
        setExitCode: () => undefined,
        onSignal: (registered) => {
          handlers = registered;
          return () => undefined;
        },
        runSpec: (_options, deps) => {
          for (const name of signals) {
            handlers?.[name]();
            seen.push(`${name}: stop=${deps.stop?.requested} aborted=${deps.signal.aborted}`);
          }
          return Promise.resolve({ exitCode: 0, reason: 'done' });
        },
      });
      await program.parseAsync(['node', 'specrun', 'run', 'demo']);
    }
    expect(seen).toEqual([
      'interrupt: stop=true aborted=false',
      'interrupt: stop=true aborted=true',
      'terminate: stop=false aborted=true',
    ]);
  });

  it('runs every spec with --all and prints the summary', async () => {
    const cliDeps = captureDeps(dir);
    const exit: number[] = [];
    const seen: RunAllOptions[] = [];
    const program = new Command('specrun');
    register(program, cliDeps, {
      isTTY: false,
      keepAwake: false,
      onSignal: () => () => undefined,
      setExitCode: (code) => void exit.push(code),
      runAll: (options) => {
        seen.push(options);
        return Promise.resolve({
          exitCode: 0,
          merged: 0,
          specs: [
            {
              spec: 'demo',
              outcome: { kind: 'ran', result: { exitCode: 0, reason: 'done' } },
              tasks: { done: 2, total: 2, blocked: 0, costUsd: 0.5 },
              costUsd: 0.5,
              durationMs: 90_000,
            },
          ],
        });
      },
    });
    await program.parseAsync(['node', 'specrun', 'run', '--all', '--retry-blocked', '--no-ui']);

    expect(seen).toEqual([{ base: 'HEAD', retryBlocked: true }]);
    expect(exit).toEqual([0]);
    const out = cliDeps.out.join('');
    expect(out).toMatch(/demo +done +2\/2 +\$0\.50 +1m 30s/);
    expect(out).toMatch(/summary: \.specrun\/logs\/all\/summary-.*\.md/);
  });

  it('refuses a spec together with --all, --task with --all and --dry-run without it', async () => {
    for (const args of [
      ['demo', '--all'],
      ['--all', '--task', 'D-1'],
      ['demo', '--dry-run'],
      ['--task', 'D-1'],
    ]) {
      const program = new Command('specrun');
      register(program, captureDeps(dir), { isTTY: false, keepAwake: false });
      await expect(program.parseAsync(['node', 'specrun', 'run', ...args])).rejects.toBeInstanceOf(
        SpecrunError,
      );
    }
  });

  it('lists runnable specs on a bare run and starts nothing', async () => {
    const specs = join(dir, 'specrun', 'specs');
    const addSpec = (name: string, log: string): void => {
      mkdirSync(join(specs, name, 'tasks'), { recursive: true });
      writeFileSync(
        join(specs, name, 'tasks.yaml'),
        stringify({
          title: name,
          tasks: [{ id: 'X-1', title: 'One', phase: 1, needs: [], model: 'default', size: 'S' }],
        }),
      );
      writeFileSync(join(specs, name, 'tasks', 'X-1.md'), '# X-1\n');
      writeFileSync(join(specs, name, 'events.jsonl'), log);
    };
    addSpec('billing', blockedTask('X-1'));
    addSpec('archive-me', doneTask('X-1', 1, 0));
    const cliDeps = captureDeps(dir);
    const exit: number[] = [];
    const program = new Command('specrun');
    const never = (): Promise<never> => Promise.reject(new Error('started a session'));
    register(program, cliDeps, {
      isTTY: false,
      keepAwake: false,
      runSpec: never,
      runAll: never,
      setExitCode: (code) => void exit.push(code),
    });
    await program.parseAsync(['node', 'specrun', 'run']);
    expect(cliDeps.out.join('')).toBe(
      [
        'Ready to run:',
        '  billing --retry-blocked  0/1  1 runnable',
        '  demo                     0/2  1 runnable',
        'Run one: specrun run <spec>',
        '',
      ].join('\n'),
    );
    expect(exit).toEqual([0]);
  });

  it('prints Nothing to run on a bare run when no spec has work', async () => {
    writeFileSync(
      join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'),
      doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0),
    );
    const cliDeps = captureDeps(dir);
    const program = new Command('specrun');
    register(program, cliDeps, { isTTY: false, keepAwake: false, setExitCode: () => undefined });
    await program.parseAsync(['node', 'specrun', 'run']);
    expect(cliDeps.out.join('')).toBe('Nothing to run\n');
  });

  it('runs again without --task, retrying blocked tasks when asked', async () => {
    writeFileSync(
      join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'),
      doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0),
    );
    const { options } = await runCli(
      ['demo', '--task', 'D-2'],
      { exitCode: 0, reason: 'done' },
      {
        isTTY: true,
        createInkReporter: fakeInk([]),
        afterRun: async (input) => void (await input.rerun({ retryBlocked: true })),
      },
      { ...captureDeps(dir), interactive: true },
    );
    expect(options).toMatchObject({ retryBlocked: true });
    expect(options).not.toHaveProperty('taskFilter');
  });

  it('asks the questions only after a complete run on a terminal', async () => {
    writeFileSync(
      join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'),
      doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0),
    );
    const asked: string[][] = [];
    const extra: RunCommandOverrides = {
      isTTY: true,
      createInkReporter: fakeInk([]),
      afterRun: (input) => {
        asked.push([...input.specs, input.closeCommand]);
        return Promise.resolve();
      },
    };
    const terminal = { ...captureDeps(dir), interactive: true };
    await runCli(['demo'], { exitCode: 0, reason: 'done' }, extra, terminal);
    await runCli(['demo', '--no-ui'], { exitCode: 0, reason: 'done' }, extra, terminal);
    await runCli(['demo'], { exitCode: 75, reason: 'paused-weekly' }, extra, terminal);
    expect(asked).toEqual([['demo', 'specrun close demo']]);
  });

  describe('improve', () => {
    const allDoneLog = (): void =>
      writeFileSync(
        join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'),
        doneTask('D-1', 1, 0) + doneTask('D-2', 1, 0),
      );
    const writeConfig = (fields: Record<string, unknown> = {}): void =>
      writeFileSync(
        join(dir, 'specrun.config.json'),
        JSON.stringify({ verify: [{ name: 't', command: 'true' }], ...fields }),
      );
    const improved: ImproveRunOptions[] = [];
    const drivers: SessionDriver[] = [];
    const logs: string[] = [];
    const base = (
      result: ImproveRunResult = { kind: 'reported', improvements: [], costUsd: 0 },
    ): RunCommandOverrides => ({
      improveRun: (options, deps) => {
        improved.push(options);
        drivers.push(deps.driver);
        return Promise.resolve(result);
      },
    });
    const ink =
      (calls: string[]): NonNullable<RunCommandOverrides['createInkReporter']> =>
      () => ({
        reporter: {
          ...nullReporter,
          log: (_level, message) => void logs.push(message),
          phase: () => void calls.push('phase'),
        },
        unmount: () => Promise.resolve(),
      });
    const ok: RunResult = { exitCode: 0, reason: 'done' };
    beforeEach(() => {
      improved.length = 0;
      drivers.length = 0;
      logs.length = 0;
    });

    it('does not run without the flag or the config key', async () => {
      allDoneLog();
      await runCli(['demo'], ok, base());
      expect(improved).toEqual([]);
    });

    it('runs with --improve and passes the spec, --model and the run driver', async () => {
      allDoneLog();
      const created: { driver: SessionDriver; burn: boolean }[] = [];
      const createSessionDriver = (driverDeps: SessionDriverDeps): SessionDriver => {
        const driver: SessionDriver = { drive: () => Promise.reject(new Error('drove')) };
        created.push({ driver, burn: driverDeps.burn });
        return driver;
      };
      await runCli(['demo', '-i', '--model', 'opus', '-b'], ok, {
        ...base(),
        createSessionDriver,
      });
      expect(improved).toEqual([{ specs: ['demo'], modelOverride: 'opus' }]);
      expect(created.map((c) => c.burn)).toEqual([true]);
      expect(drivers).toEqual([created[0]?.driver]);
    });

    it('runs by config default, and --no-improve overrides it', async () => {
      allDoneLog();
      writeConfig({ improveAfterRun: true });
      await runCli(['demo'], ok, base());
      await runCli(['demo', '--no-improve'], ok, base());
      expect(improved).toHaveLength(1);
    });

    it('is not run after an exit code other than 0', async () => {
      allDoneLog();
      await runCli(['demo', '-i'], { exitCode: 75, reason: 'paused-weekly' }, base());
      expect(improved).toEqual([]);
    });

    it('is skipped with a reason while tasks are open', async () => {
      await runCli(['demo', '-i'], ok, { ...base(), isTTY: true, createInkReporter: ink([]) });
      expect(improved).toEqual([]);
      expect(logs).toEqual(['improve skipped — 2 task(s) not done']);
    });

    it('is skipped when a stop was requested', async () => {
      allDoneLog();
      let requestStop: (() => void) | undefined;
      const mount = ink([]);
      await runCli(
        ['demo', '-i'],
        () => {
          requestStop?.();
          return Promise.resolve(ok);
        },
        {
          ...base(),
          isTTY: true,
          createInkReporter: (controls) => {
            requestStop = () => controls.requestStop();
            return mount(controls);
          },
        },
      );
      expect(improved).toEqual([]);
      expect(logs).toContain('improve skipped — stop requested');
    });

    it('runs once, before the chime and the questions, and not after a rerun', async () => {
      allDoneLog();
      writeConfig({ chimeOnFinish: true, chimeSilentBetween: null });
      const order: string[] = [];
      const extra: RunCommandOverrides = {
        isTTY: true,
        createInkReporter: ink([]),
        improveRun: () => {
          order.push('improve');
          return Promise.resolve({ kind: 'reported', improvements: [], costUsd: 0 });
        },
        chime: () => {
          order.push('chime');
          return Promise.resolve('key');
        },
        afterRun: async (input) => {
          order.push('questions');
          await input.rerun({ retryBlocked: false });
        },
      };
      await runCli(['demo', '-i'], ok, extra, { ...captureDeps(dir), interactive: true });
      expect(order).toEqual(['improve', 'chime', 'questions', 'chime']);
    });

    it('runs with --no-ui and without a terminal', async () => {
      allDoneLog();
      await runCli(['demo', '-i', '--no-ui'], ok, { ...base(), isTTY: true });
      await runCli(['demo', '-i'], ok, base());
      expect(improved).toHaveLength(2);
    });

    it('passes every spec with --all', async () => {
      allDoneLog();
      const program = new Command('specrun');
      register(program, captureDeps(dir), {
        ...base(),
        isTTY: false,
        keepAwake: false,
        onSignal: () => () => undefined,
        setExitCode: () => undefined,
        runAll: () => Promise.resolve({ exitCode: 0, merged: 0, specs: [] }),
      });
      await program.parseAsync(['node', 'specrun', 'run', '--all', '-i']);
      expect(improved).toEqual([{ specs: ['demo'] }]);
    });

    it('keeps exit code 0 when improve fails or throws', async () => {
      allDoneLog();
      const failed = await runCli(['demo', '-i'], ok, base({ kind: 'failed', why: 'boom' }));
      const thrown = await runCli(['demo', '-i'], ok, {
        improveRun: () => Promise.reject(new Error('crashed')),
      });
      expect(failed.exit).toEqual([0]);
      expect(thrown.exit).toEqual([0]);
    });

    it('exits 130 when improve is interrupted', async () => {
      allDoneLog();
      const { exit } = await runCli(['demo', '-i'], ok, base({ kind: 'interrupted' }));
      expect(exit).toEqual([130]);
    });
  });

  describe('without specrun.config.json', () => {
    beforeEach(() => rmSync(join(dir, 'specrun.config.json')));

    it('fails with a hint outside a terminal', async () => {
      await expect(runCli(['demo'], { exitCode: 0, reason: 'done' })).rejects.toThrow(
        /specrun init/,
      );
    });

    it('offers the wizard in a terminal, then runs', async () => {
      // Offer, then the wizard: the fixture's specs folder, no worktree, default check, no docs, default
      // limits, after a run, no check run.
      const scripted = createScriptedPrompter([
        '',
        'specrun',
        'specs',
        'n',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'n',
      ]);
      const cliDeps = { ...captureDeps(dir), interactive: true, prompter: () => scripted.prompter };
      const { exit } = await runCli(['demo'], { exitCode: 0, reason: 'done' }, {}, cliDeps);
      expect(scripted.prompts[0]).toMatch(
        /^No specrun.config.json in .* — set it up now\? \[Y\/n\] $/,
      );
      expect(existsSync(join(dir, 'specrun.config.json'))).toBe(true);
      expect(exit).toEqual([0]);
    });

    it('stops when the offer is declined', async () => {
      const scripted = createScriptedPrompter(['n']);
      const cliDeps = { ...captureDeps(dir), interactive: true, prompter: () => scripted.prompter };
      await expect(
        runCli(['demo'], { exitCode: 0, reason: 'done' }, {}, cliDeps),
      ).rejects.toMatchObject({ code: 'config-missing' });
    });
  });
});
