import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureDeps,
  eventLine,
  makeTempRepo,
  writeDemoSpec,
} from '../../../test/fixtures/specRepo.js';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { writeAdrOfSpecs } from '../../../test/fixtures/adr.js';
import { writeArchivedHistory } from '../../../test/fixtures/archive.js';
import { improveFinishedFields, improvementFinding } from '../../../test/fixtures/improve.js';
import { doneTask } from '../../../test/fixtures/taskEvents.js';
import { readArchivedHistories } from '../../archive/history.js';
import { ConfigSchema } from '../../config/configSchema.js';
import { readEvents } from '../../events/eventStore.js';
import type { UsageSnapshot } from '../../limits/usage.js';
import { runCommand, type InteractiveResult, type ProcessRunner } from '../../process/run.js';
import { register } from './review.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  const specDir = writeDemoSpec(dir);
  writeFileSync(
    join(specDir, 'events.jsonl'),
    doneTask(
      'D-1',
      10,
      0.3,
      eventLine({
        t: 'task.completed',
        task: 'D-1',
        sessionId: null,
        payload: {
          summary: 's',
          commitMessage: 'm',
          notes: [],
          deviations: [
            { kind: 'scope', what: 'extra file', why: 'needed' },
            { kind: 'test-trap', what: 'flaky', why: 'timing' },
          ],
        },
      }),
    ),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Launch {
  cmd: string;
  args: readonly string[];
  cwd: string;
  env: unknown;
}

function writeAccounts(): void {
  const home = join(dir, '.test-home', '.specrun');
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      accounts: [
        { name: 'lorem', token: { env: 'LOREM_TOKEN' } },
        { name: 'ipsum', token: { env: 'IPSUM_TOKEN' } },
      ],
    }),
  );
}

const TOKEN_ENV = { LOREM_TOKEN: 'lorem-token', IPSUM_TOKEN: 'ipsum-token' };

const NOW = new Date('2026-01-01T10:00:00.000Z');
const usage = (session: number, weekly: number): UsageSnapshot => ({
  session: { leftPercent: session, resetsAt: new Date(NOW.getTime() + 80 * 60_000) },
  weekly: { leftPercent: weekly, resetsAt: new Date(NOW.getTime() + 2 * 86_400_000) },
  source: 'probe',
  at: NOW,
  rejected: false,
});
type ProbeByToken = Readonly<Record<string, UsageSnapshot>>;
const HEALTHY: ProbeByToken = { 'lorem-token': usage(80, 60), 'ipsum-token': usage(80, 60) };

async function review(
  args: string[],
  {
    interactive = true,
    result = { code: 0, error: null } as InteractiveResult,
    answers = [] as string[],
    env = {} as Record<string, string>,
    probes = HEALTHY,
    // No git here: every git call fails, so commits and branches are simply unknown.
    run = (() =>
      Promise.resolve({ code: 128, stdout: '', stderr: 'no git', durationMs: 0 })) as ProcessRunner,
  } = {},
): Promise<{
  launches: Launch[];
  exit: number[];
  out: string;
  err: string;
  prompts: string[];
}> {
  const scripted = createScriptedPrompter(answers);
  const deps = { ...captureDeps(dir), interactive, env, prompter: () => scripted.prompter };
  const launches: Launch[] = [];
  const exit: number[] = [];
  const program = new Command('specrun');
  register(program, deps, {
    run,
    launch: (cmd, launchArgs, opts) => {
      launches.push({ cmd, args: launchArgs, cwd: opts.cwd, env: opts.env });
      return Promise.resolve(result);
    },
    setExitCode: (code) => void exit.push(code),
    accounts: {
      probe: ({ env: probeEnv }) => {
        const token = probeEnv?.['CLAUDE_CODE_OAUTH_TOKEN'];
        return Promise.resolve(token === undefined ? null : (probes[token] ?? null));
      },
    },
  });
  await program.parseAsync(['node', 'specrun', 'review', ...args]);
  return {
    launches,
    exit,
    out: deps.out.join(''),
    err: deps.err.join(''),
    prompts: scripted.prompts,
  };
}

describe('specrun review', () => {
  it('starts Claude with the context file and the listing as the first message', async () => {
    const { launches, exit, out } = await review(['demo', '--kind', 'scope'], {
      result: { code: 3, error: null },
    });

    expect(out).toContain(
      'Reviewing 1 deviation(s) with Claude — context in .specrun/review/demo.md',
    );
    expect(launches).toHaveLength(1);
    const [launch] = launches;
    expect(launch?.cmd).toBe('claude');
    expect(launch?.cwd).toBe(dir);
    expect(launch?.args[0]).toBe('--append-system-prompt-file');
    const file = launch?.args[1] ?? '';
    expect(file).toBe(join(dir, '.specrun', 'review', 'demo.md'));
    const systemPrompt = readFileSync(file, 'utf8');
    expect(systemPrompt).toContain('# Deviation review');
    expect(systemPrompt).toContain('## Spec demo — Demo');
    expect(systemPrompt).toContain(
      '<brief path="specrun/specs/demo/tasks/D-1.md">\n# D-1\n</brief>',
    );
    expect(systemPrompt).toContain('No commit');
    const message = launch?.args[2] ?? '';
    expect(message).toContain('(`specrun review demo --kind scope`)');
    expect(message).toContain('demo/D-1 [scope] extra file — needed');
    expect(message).not.toContain('flaky');
    // Claude's exit code becomes ours.
    expect(exit).toEqual([3]);
  });

  it('prints what Claude would get with --print, also without a terminal', async () => {
    const { launches, out } = await review(['--print'], { interactive: false });
    expect(launches).toEqual([]);
    expect(out).toContain('# Review context');
    expect(out).toContain("Let's review these deviations together (`specrun review`)");
  });

  it('needs a terminal otherwise, and something to review', async () => {
    await expect(review([], { interactive: false })).rejects.toThrow('needs a terminal');
    const empty = await review(['--kind', 'constraint']);
    expect(empty.launches).toEqual([]);
    expect(empty.out).toBe('No deviations, improvements or proposed ADRs — nothing to review.\n');
  });

  describe('proposed ADRs', () => {
    const adrConfig = ConfigSchema.parse({ verify: [{ name: 'test', command: 'true' }] });

    it('starts on proposed ADRs alone and leaves the zero deviation part out', async () => {
      writeAdrOfSpecs(dir, adrConfig, 'use-event-log', 'proposed', ['demo']);
      writeAdrOfSpecs(dir, adrConfig, 'use-old-log', 'accepted', ['demo']);
      writeAdrOfSpecs(dir, adrConfig, 'use-other-log', 'proposed', ['other']);
      const { launches, out } = await review(['demo', '--kind', 'constraint']);

      expect(out).toContain(
        'Reviewing 1 proposed ADR(s) with Claude — context in .specrun/review/demo.md',
      );
      const prompt = readFileSync(String(launches[0]?.args[1]), 'utf8');
      expect(prompt).toContain('Proposed ADRs');
      expect(prompt).toContain('specrun/adr/use-event-log.md');
      expect(prompt).not.toContain('use-old-log');
      expect(prompt).not.toContain('use-other-log');
      expect(String(launches[0]?.args[2])).toContain('1 proposed ADR(s)');
    });

    it('counts both parts and asks to mark only deviations', async () => {
      writeAdrOfSpecs(dir, adrConfig, 'use-event-log', 'proposed', ['demo']);
      const { out, prompts } = await review(['demo', '--kind', 'scope'], { answers: ['n'] });
      expect(out).toContain('Reviewing 1 deviation(s) and 1 proposed ADR(s) with Claude');
      expect(prompts.join('')).toContain('Mark the 1 deviation(s) as reviewed?');
    });

    it('does not ask about reviewing with no deviations', async () => {
      writeAdrOfSpecs(dir, adrConfig, 'use-event-log', 'proposed', ['demo']);
      const { prompts } = await review(['demo', '--kind', 'constraint']);
      expect(prompts).toEqual([]);
    });
  });

  describe('improvements', () => {
    const eventsFile = (): string => join(dir, 'specrun', 'specs', 'demo', 'events.jsonl');
    const report = (): void =>
      appendFileSync(
        eventsFile(),
        eventLine(
          improveFinishedFields('reported', [improvementFinding('Extract pricing policy')]),
        ),
      );

    it('starts on improvements alone, with --kind leaving them out', async () => {
      report();
      const both = await review(['demo'], { answers: ['n'] });
      expect(both.out).toContain('Reviewing 2 deviation(s) and 1 improvement(s) with Claude');
      expect(both.prompts.join('')).toContain(
        'Mark the 2 deviation(s) and 1 improvement(s) as reviewed?',
      );
      const kind = await review(['demo', '--kind', 'scope'], { answers: ['n'] });
      expect(kind.out).toContain('Reviewing 1 deviation(s) with Claude');

      writeFileSync(eventsFile(), readFileSync(eventsFile(), 'utf8').split('\n')[0] + '\n');
      writeFileSync(eventsFile(), doneTask('D-1', 10, 0.3));
      report();
      const alone = await review(['demo'], { answers: ['n'] });
      expect(alone.out).toContain('Reviewing 1 improvement(s) with Claude');
      expect(alone.prompts.join('')).toContain('Mark the 1 improvement(s) as reviewed?');
    });

    it('marks them in the log, so a second review skips them', async () => {
      writeFileSync(eventsFile(), doneTask('D-1', 10, 0.3));
      report();
      await review(['demo'], { answers: [''] });
      const { events } = readEvents(eventsFile());
      expect(events.at(-1)).toMatchObject({
        t: 'improvements.reviewed',
        improvements: [expect.stringMatching(/^[0-9a-f]{12}$/)],
      });
      const done = await review(['demo']);
      expect(done.launches).toEqual([]);
      expect(done.out).toBe(
        'All 1 finding(s) were reviewed before — --include-reviewed shows them again.\n',
      );
      const again = await review(['demo', '--include-reviewed'], { answers: ['n'] });
      expect(again.out).toContain('Reviewing 1 improvement(s) with Claude');
    });

    it('rewrites history.json of archived specs once', async () => {
      writeArchivedHistory(dir, 'old', []);
      const file = join(dir, 'specrun', 'specs', 'archive', 'old', 'history.json');
      const history = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(
        file,
        JSON.stringify({
          ...history,
          improvements: [
            { ...improvementFinding('Extract pricing policy'), spec: 'old', id: 'abc123def456' },
          ],
        }),
      );
      const { out } = await review(['old'], { answers: [''] });
      expect(out).toContain('Marked as reviewed in specrun/specs/archive/old/history.json');
      const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
      expect(readArchivedHistories(dir, config)[0]?.improvements[0]?.reviewed).toBe(true);
    });
  });

  it('marks the reviewed deviations on yes, so the next review skips them', async () => {
    const first = await review(['demo', '--kind', 'scope'], { answers: [''] });
    expect(first.prompts).toEqual(['Mark the 1 deviation(s) as reviewed? [Y/n] ']);
    expect(first.out).toContain('Marked as reviewed in specrun/specs/demo/events.jsonl');
    const { events } = readEvents(join(dir, 'specrun', 'specs', 'demo', 'events.jsonl'));
    expect(events.at(-1)).toMatchObject({
      t: 'deviations.reviewed',
      deviations: [{ task: 'D-1', id: expect.stringMatching(/^[0-9a-f]{12}$/) }],
    });

    // Only the test trap is left; --include-reviewed brings the scope one back.
    const second = await review([], { answers: ['n'] });
    expect(second.launches[0]?.args[2]).toContain('demo/D-1 [test-trap] flaky');
    expect(second.launches[0]?.args[2]).not.toContain('extra file');
    const again = await review(['--include-reviewed'], { answers: ['n'] });
    expect(again.prompts).toEqual(['Mark the 1 deviation(s) as reviewed? [Y/n] ']);
    expect(again.launches[0]?.args[2]).toContain('demo/D-1 [scope] (reviewed) extra file');

    await review([], { answers: ['y'] });
    const done = await review([]);
    expect(done.launches).toEqual([]);
    expect(done.out).toBe(
      'All 2 finding(s) were reviewed before — --include-reviewed shows them again.\n',
    );
  });

  it('rewrites history.json for archived specs', async () => {
    writeArchivedHistory(dir, 'old', [
      {
        spec: 'old',
        task: 'OLD-1',
        kind: 'spec-bug',
        decision: null,
        what: 'wrong path',
        why: 'moved',
        question: null,
      },
    ]);
    const { out } = await review(['old'], { answers: [''] });
    expect(out).toContain('Marked as reviewed in specrun/specs/archive/old/history.json');
    const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
    expect(readArchivedHistories(dir, config)[0]?.deviations[0]?.reviewed).toBe(true);
  });

  it('asks nothing when Claude fails, and nothing is marked on no', async () => {
    const failed = await review(['demo'], { result: { code: 1, error: null } });
    expect(failed.prompts).toEqual([]);
    const declined = await review(['demo'], { answers: ['n'] });
    expect(declined.out).not.toContain('Marked');
    expect((await review(['demo'], { answers: ['n'] })).launches).toHaveLength(1);
  });

  it('offers to commit the marks, leaving changes from before alone', async () => {
    rmSync(join(dir, '.git'), { recursive: true });
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    const git = (...args: string[]): string =>
      execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
    writeFileSync(join(dir, '.gitignore'), '.specrun/\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'spec');
    const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });

    const declined = await review(['demo', '--kind', 'scope'], { answers: ['', 'n'], run });
    expect(declined.prompts[1]).toBe('Commit the review changes in the main checkout? [Y/n] ');
    expect(declined.out).toContain('Uncommitted changes left — specrun close refuses');

    const dirty = await review(['demo'], { answers: [''], run });
    expect(dirty.prompts).toHaveLength(1);

    git('checkout', '-q', '--', '.');
    await review(['demo'], { answers: ['', ''], run });
    expect(git('log', '-1', '--format=%s')).toBe('docs(demo): review deviations');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('explains a missing claude binary', async () => {
    await expect(
      review([], { result: { code: -1, error: 'spawn claude ENOENT' } }),
    ).rejects.toThrow('Could not start claude');
  });

  describe('accounts', () => {
    const tokenOf = (env: unknown): unknown =>
      (env as Record<string, string | undefined>)['CLAUDE_CODE_OAUTH_TOKEN'];

    it('launches on the priority account', async () => {
      writeAccounts();
      const { launches } = await review([], { env: TOKEN_ENV, answers: ['n'] });
      expect(tokenOf(launches[0]?.env)).toBe('lorem-token');
    });

    it('--account picks another one', async () => {
      writeAccounts();
      const { launches } = await review(['--account', 'ipsum'], { env: TOKEN_ENV, answers: ['n'] });
      expect(tokenOf(launches[0]?.env)).toBe('ipsum-token');
    });

    it('moves on when the priority account is out for the week', async () => {
      writeAccounts();
      const { launches, out, err } = await review([], {
        env: TOKEN_ENV,
        answers: ['n'],
        probes: { 'lorem-token': usage(80, 2), 'ipsum-token': usage(80, 60) },
      });
      expect(tokenOf(launches[0]?.env)).toBe('ipsum-token');
      expect(out).toContain('Using account ipsum — lorem: week 2% left (resets in 2d 0h)');
      expect(err).toContain('Checking account usage…');
    });

    it('starts nothing when no account has capacity', async () => {
      writeAccounts();
      const result = review([], {
        env: TOKEN_ENV,
        probes: { 'lorem-token': usage(80, 2), 'ipsum-token': usage(4, 60) },
      });
      await expect(result).rejects.toMatchObject({
        code: 'account-none',
        details: [
          'lorem: week 2% left (resets in 2d 0h)',
          'ipsum: 5h 4% left (resets in 1h 20m)',
          'use --account <name> to start anyway',
        ],
      });
    });

    it('--account starts on a low account with a warning', async () => {
      writeAccounts();
      const { launches, err } = await review(['--account', 'lorem'], {
        env: TOKEN_ENV,
        answers: ['n'],
        probes: { 'lorem-token': usage(80, 2) },
      });
      expect(tokenOf(launches[0]?.env)).toBe('lorem-token');
      expect(err).toContain('warning: account lorem: week 2% left (resets in 2d 0h)');
    });

    it('fails on an unknown account without launching', async () => {
      writeAccounts();
      await expect(review(['--account', 'dolor'], { env: TOKEN_ENV })).rejects.toMatchObject({
        code: 'account-unknown',
      });
    });

    it('--print resolves no token', async () => {
      writeAccounts();
      const { launches, out } = await review(['--print', '--account', 'dolor']);
      expect(launches).toEqual([]);
      expect(out).not.toContain('token');
    });
  });
});
