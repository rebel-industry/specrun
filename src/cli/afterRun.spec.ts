import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { createScriptedPrompter } from '../../test/fakes/fakePrompter.js';
import {
  captureDeps,
  eventLine,
  makeTempRepo,
  writeDemoSpec,
} from '../../test/fixtures/specRepo.js';
import { improveFinishedFields, improvementFinding } from '../../test/fixtures/improve.js';
import { blockedTask, doneTask } from '../../test/fixtures/taskEvents.js';
import { ConfigSchema } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { deviationId } from '../stats/aggregate.js';
import { afterRun, allDone, type AfterRunInput } from './afterRun.js';
import type { Prompter } from './prompter.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });

const deviation = eventLine({
  t: 'task.completed',
  task: 'D-1',
  sessionId: null,
  payload: {
    summary: 's',
    commitMessage: 'm',
    notes: [],
    deviations: [{ kind: 'scope', what: 'extra file', why: 'needed' }],
  },
});

const scopeEntry = {
  task: 'D-1',
  kind: 'scope',
  decision: null,
  what: 'extra file',
  why: 'needed',
} as const;

const reviewedEvent = (task = 'D-1'): string =>
  eventLine({
    t: 'deviations.reviewed',
    deviations: [{ task, id: deviationId({ ...scopeEntry, task }) }],
  });

/** Marks D-1's deviation, as `specrun review` does, and commits the mark. */
function markReviewed(): void {
  writeFileSync(join(specDir, 'events.jsonl'), reviewedEvent(), { flag: 'a' });
  git(repo, 'commit', '-q', '-am', 'reviewed');
}

let repo: string;
let specDir: string;

function finish(withDeviation: boolean): void {
  writeFileSync(
    join(specDir, 'events.jsonl'),
    doneTask('D-1', 5, 0.1, withDeviation ? deviation : '') + doneTask('D-2', 5, 0.1),
  );
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'done');
}

beforeEach(() => {
  repo = makeTempRepo();
  rmSync(join(repo, '.git'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  specDir = writeDemoSpec(repo);
  writeFileSync(join(repo, '.gitignore'), '.specrun/\n');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

interface Trace {
  calls: string[];
  prompts: string[];
}

async function answer(
  answers: string[],
  input: Partial<AfterRunInput> = {},
  prompter?: () => Prompter,
): Promise<Trace> {
  const calls: string[] = [];
  const scripted = createScriptedPrompter(answers);
  const deps = {
    ...captureDeps(repo),
    interactive: true,
    prompter: prompter ?? (() => scripted.prompter),
  };
  await afterRun(
    {
      repoRoot: repo,
      config,
      specs: ['demo'],
      rerun: () => {
        calls.push('rerun');
        return Promise.resolve(true);
      },
      review: () => {
        calls.push('review');
        return Promise.resolve(0);
      },
      close: () => {
        calls.push('close');
        return Promise.resolve();
      },
      closeCommand: 'specrun close demo',
      run,
      ...input,
    },
    deps,
  );
  calls.push(...deps.out);
  return { calls, prompts: scripted.prompts };
}

describe('afterRun', () => {
  it('offers the review for improvements alone, and counts both parts', async () => {
    const report = eventLine(
      improveFinishedFields('reported', [
        improvementFinding('Extract pricing policy'),
        improvementFinding('Split cart totals', { problem: 'Totals mix display and tax.' }),
      ]),
    );
    writeFileSync(
      join(specDir, 'events.jsonl'),
      doneTask('D-1', 5, 0.1) + doneTask('D-2', 5, 0.1) + report,
    );
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'done');
    const alone = await answer(['n']);
    expect(alone.prompts).toEqual([
      'Run specrun review on the finished specs? (2 improvements) [Y/n] ',
    ]);

    writeFileSync(
      join(specDir, 'events.jsonl'),
      doneTask('D-1', 5, 0.1, deviation) + doneTask('D-2', 5, 0.1) + report,
    );
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'more');
    const both = await answer(['n']);
    expect(both.prompts).toEqual([
      'Run specrun review on the finished specs? (1 deviation, 2 improvements) [Y/n] ',
    ]);
  });

  it('offers the review, then the close', async () => {
    finish(true);
    const { calls, prompts } = await answer(['', 'y'], {
      review: () => {
        markReviewed();
        return Promise.resolve(0);
      },
    });
    expect(prompts).toEqual([
      'Run specrun review on the finished specs? (1 deviation) [Y/n] ',
      'Run specrun close on the finished specs? [Y/n] ',
    ]);
    expect(calls).toEqual(['close']);
  });

  it('exits when the review is declined', async () => {
    finish(true);
    const { calls } = await answer(['n']);
    expect(calls).toEqual(['Not closing demo: 1 unreviewed deviation — specrun review demo\n']);
  });

  it('goes straight to the close without deviations', async () => {
    finish(false);
    const { calls, prompts } = await answer(['']);
    expect(prompts).toEqual(['Run specrun close on the finished specs? [Y/n] ']);
    expect(calls).toEqual(['close']);
  });

  it('goes straight to the close when every deviation was reviewed before', async () => {
    finish(true);
    writeFileSync(
      join(specDir, 'events.jsonl'),
      eventLine({
        t: 'deviations.reviewed',
        deviations: [{ task: 'D-1', id: deviationId(scopeEntry) }],
      }),
      { flag: 'a' },
    );
    git(repo, 'commit', '-q', '-am', 'reviewed');
    const { calls, prompts } = await answer(['']);
    expect(prompts).toEqual(['Run specrun close on the finished specs? [Y/n] ']);
    expect(calls).toEqual(['close']);
  });

  describe('with a fix task added by the review', () => {
    const eventsFile = (): string => join(specDir, 'events.jsonl');
    const append = (events: string): void => writeFileSync(eventsFile(), events, { flag: 'a' });
    const addFixTask = (): Promise<number> => {
      writeFileSync(
        join(specDir, 'tasks.yaml'),
        `title: Demo
tasks:
  - { id: D-1, title: First, phase: 1, needs: [], model: default, size: S }
  - { id: D-2, title: Second, phase: 1, needs: [D-1], model: strong, size: M }
  - { id: D-3, title: Fix, phase: 2, needs: [], model: default, size: S }
`,
      );
      writeFileSync(join(specDir, 'tasks', 'D-3.md'), '# D-3\n');
      append(reviewedEvent());
      return Promise.resolve(0);
    };
    const firstQuestions = [
      'Run specrun review on the finished specs? (1 deviation) [Y/n] ',
      'Commit the review changes in the main checkout? [Y/n] ',
      'Run the 1 unfinished task? [Y/n] ',
    ];

    it('commits the changes and runs the task before closing', async () => {
      finish(true);
      const { calls, prompts } = await answer(['', '', '', ''], {
        review: addFixTask,
        rerun: () => {
          append(doneTask('D-3', 5, 0.1));
          git(repo, 'commit', '-q', '-am', 'fix');
          return Promise.resolve(true);
        },
      });
      expect(prompts).toEqual([
        ...firstQuestions,
        'Run specrun close on the finished specs? [Y/n] ',
      ]);
      expect(calls).toEqual(['close']);
      expect(git(repo, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('docs(demo): review deviations');
    });

    it('offers the review again for deviations of the task', async () => {
      finish(true);
      let reviews = 0;
      const { calls, prompts } = await answer(['', '', '', '', '', ''], {
        review: () => {
          reviews += 1;
          if (reviews === 1) return addFixTask();
          append(reviewedEvent('D-3'));
          return Promise.resolve(0);
        },
        rerun: () => {
          append(doneTask('D-3', 5, 0.1, deviation.replace('"D-1"', '"D-3"')));
          git(repo, 'commit', '-q', '-am', 'fix');
          return Promise.resolve(true);
        },
      });
      expect(prompts).toEqual([
        ...firstQuestions,
        'Run specrun review on the finished specs? (1 deviation) [Y/n] ',
        'Commit the review changes in the main checkout? [Y/n] ',
        'Run specrun close on the finished specs? [Y/n] ',
      ]);
      expect(calls).toEqual(['close']);
    });

    it('stops with a hint when the run leaves the task blocked', async () => {
      finish(true);
      const { calls, prompts } = await answer(['', '', ''], {
        review: addFixTask,
        rerun: () => {
          append(blockedTask('D-3'));
          return Promise.resolve(false);
        },
      });
      expect(prompts).toEqual(firstQuestions);
      expect(calls).toEqual([
        'Not closing demo: 1 unfinished task (blocked) — specrun run demo --retry-blocked\n',
      ]);
    });
  });

  it('offers the review again when nothing was marked as reviewed', async () => {
    finish(true);
    const { calls, prompts } = await answer(['', 'n']);
    expect(prompts).toHaveLength(2);
    expect(calls).toEqual([
      'review',
      'Not closing demo: 1 unreviewed deviation — specrun review demo\n',
    ]);
  });

  it('offers the review for a proposed ADR alone', async () => {
    finish(false);
    writeAdrOfSpecs(repo, config, 'order-export-format', 'proposed', ['demo']);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'adr');
    const { prompts } = await answer(['n']);
    expect(prompts).toEqual(['Run specrun review on the finished specs? (1 proposed ADR) [Y/n] ']);
  });

  it('neither commits nor runs a spec the review left invalid', async () => {
    finish(true);
    const review = (): Promise<number> => {
      writeFileSync(
        join(specDir, 'tasks.yaml'),
        `title: Demo
tasks:
  - { id: D-1, title: First, phase: 1, needs: [], model: default, size: S }
  - { id: D-2, title: Second, phase: 1, needs: [D-1], model: strong, size: M }
  - { id: D-3, title: Fix, phase: 2, needs: [], model: default, size: XXS }
`,
      );
      writeFileSync(join(specDir, 'tasks', 'D-3.md'), '# D-3\n');
      return Promise.resolve(0);
    };
    const { calls, prompts } = await answer([''], { review });

    expect(prompts).toEqual(['Run specrun review on the finished specs? (1 deviation) [Y/n] ']);
    expect(calls.join('')).toContain('Not committing: the review left an invalid spec');
    expect(calls.join('')).toContain('tasks.2.size: ');
    expect(git(repo, 'log', '-1', '--format=%s')).toBe('done');
  });

  it('does not offer the close over changes that were there before', async () => {
    finish(false);
    writeFileSync(join(repo, 'scratch.txt'), 'mine\n');
    const { calls, prompts } = await answer([]);
    expect(prompts).toEqual([]);
    expect(calls.join('')).toContain('Not offering specrun close demo: uncommitted changes');
  });

  it('takes Ctrl+C at a question as no', async () => {
    finish(true);
    const cancelled: Prompter = {
      text: () => Promise.reject(new Error('unused')),
      confirm: () => Promise.reject(new SpecrunError('cancelled', 'Cancelled')),
      choose: () => Promise.reject(new Error('unused')),
      close: () => undefined,
    };
    const { calls } = await answer([], {}, () => cancelled);
    expect(calls).toEqual(['Not closing demo: 1 unreviewed deviation — specrun review demo\n']);
  });
});

describe('allDone', () => {
  it('needs every task of every spec done', () => {
    expect(allDone(repo, config, ['demo'])).toBe(false);
    finish(false);
    expect(allDone(repo, config, ['demo'])).toBe(true);
    expect(allDone(repo, config, [])).toBe(false);
  });
});
