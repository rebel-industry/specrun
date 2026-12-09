import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { writeArchivedHistory } from '../../test/fixtures/archive.js';
import { improvementFinding } from '../../test/fixtures/improve.js';
import type { ImprovementEntry } from '../improve/improvements.js';
import { eventLine, makeTempRepo, writeDemoSpec } from '../../test/fixtures/specRepo.js';
import { doneTask } from '../../test/fixtures/taskEvents.js';
import { loadRunHistory } from '../cli/specInputs.js';
import { loadConfig } from '../config/loadConfig.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { deviationEntries, deviationId, type DeviationEntry } from '../stats/aggregate.js';
import { gatherReviewContext, readmeFacts, type ReviewLocation } from './reviewContext.js';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const run: ProcessRunner = (cmd, args, opts) => runCommand(cmd, args, { ...opts, env });
const sh = (dir: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });

const README = [
  '# Demo',
  '',
  '| ID    | Topic | Decision        |',
  '| ----- | ----- | --------------- |',
  '| DMD-1 | Rules | Never touch X.  |',
  '| DMD-2 | Model | Keep the alias. |',
  '',
  '| #  | Question | Answer |',
  '| -- | -------- | ------ |',
  '| Q1 | Which?   | This.  |',
  '',
].join('\n');

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
  rmSync(join(dir, '.git'), { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  const specDir = writeDemoSpec(dir);
  writeFileSync(join(specDir, 'README.md'), README);
  writeFileSync(join(specDir, 'TASK_PROMPT.md'), 'Run {TASK} carefully.\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'spec');

  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'rules.txt'), 'allow all\n');
  writeFileSync(join(dir, 'src', 'other.txt'), 'untouched by deviations\n');
  writeFileSync(join(specDir, 'PROGRESS.md'), 'generated\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'feat: rules (D-1)\n\nChanged the rules.\n\nSpecrun-Task: D-1');
  const sha = sh(dir, 'rev-parse', 'HEAD').trim();

  const completed = eventLine({
    t: 'task.completed',
    task: 'D-1',
    sessionId: null,
    payload: {
      summary: 's',
      commitMessage: 'm',
      notes: [],
      deviations: [
        { kind: 'spec-bug', what: 'changed rules.txt despite DMD-1', why: 'the brief asked' },
      ],
    },
  });
  writeFileSync(
    join(specDir, 'events.jsonl'),
    doneTask('D-1', 10, 0.3, completed).replace('abcdef1234', sha),
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('gatherReviewContext', () => {
  it('collects the config, briefs, commit, mentioned diffs, decisions and next ids', async () => {
    const config = loadConfig(dir);
    const { inputs, archived } = loadRunHistory(dir, config, ['demo']);
    const context = await gatherReviewContext({
      repoRoot: dir,
      config,
      inputs,
      archived,
      entries: deviationEntries(inputs),
      improvements: [],
      run,
    });

    expect(context.config).toContain('"verify"');
    expect(context.specs).toHaveLength(1);
    const [spec] = context.specs;
    expect(spec).toMatchObject({
      name: 'demo',
      title: 'Demo',
      location: {
        kind: 'live',
        files: 'specrun/specs/demo',
        worktree: null,
        branch: 'specrun/demo',
        merged: null,
      },
      taskPrompt: 'Run {TASK} carefully.\n',
      readmePath: 'specrun/specs/demo/README.md',
      decisions: ['| DMD-1 | Rules | Never touch X.  |'],
      lastRow: { decision: 6, question: 10 },
      next: { task: 'D-3', decision: 'DMD-3', question: 'Q2' },
    });
    const [task] = spec?.tasks ?? [];
    expect(task).toMatchObject({
      id: 'D-1',
      title: 'First',
      briefPath: 'specrun/specs/demo/tasks/D-1.md',
      brief: '# D-1\n',
    });
    expect(task?.commit?.message).toBe('feat: rules (D-1)\n\nChanged the rules.');
    expect(task?.commit?.files).toEqual(['+1 −0 src/other.txt', '+1 −0 src/rules.txt']);
    // Only the file a deviation names gets its diff.
    expect(task?.commit?.diffs.map((d) => d.path)).toEqual(['src/rules.txt']);
    expect(task?.commit?.diffs[0]?.diff).toContain('+allow all');
  });
});

describe('gatherReviewContext proposed ADRs', () => {
  async function gather(names: string[]): ReturnType<typeof gatherReviewContext> {
    const config = loadConfig(dir);
    const { inputs, archived } = loadRunHistory(dir, config, names);
    return gatherReviewContext({
      repoRoot: dir,
      config,
      inputs,
      archived,
      entries: [],
      improvements: [],
      run,
    });
  }

  it('lists only proposed ADRs of the spec, read from the worktree when one exists', async () => {
    const config = loadConfig(dir);
    writeAdrOfSpecs(dir, config, 'use-checkout-adr', 'proposed', ['demo']);
    writeAdrOfSpecs(dir, config, 'use-accepted-adr', 'accepted', ['demo']);
    writeAdrOfSpecs(dir, config, 'use-other-adr', 'proposed', ['other']);
    const worktree = join(dir, '.specrun', 'worktrees', 'demo');
    cpSync(join(dir, 'specrun', 'specs'), join(worktree, 'specrun', 'specs'), { recursive: true });
    writeAdrOfSpecs(worktree, config, 'use-worktree-adr', 'proposed', ['demo']);

    const { specs } = await gather(['demo']);

    expect(specs).toHaveLength(1);
    expect(specs[0]?.tasks).toEqual([]);
    expect(specs[0]?.proposedAdrs.map((a) => [a.path, a.title])).toEqual([
      ['.specrun/worktrees/demo/specrun/adr/use-worktree-adr.md', 'Use use worktree adr'],
    ]);
    expect(specs[0]?.proposedAdrs[0]?.content).toContain('status: proposed');
  });

  it('reads the main checkout without a worktree', async () => {
    writeAdrOfSpecs(dir, loadConfig(dir), 'use-checkout-adr', 'proposed', ['demo']);
    const { specs } = await gather([]);
    expect(specs[0]?.proposedAdrs.map((a) => a.path)).toEqual(['specrun/adr/use-checkout-adr.md']);
  });
});

describe('gatherReviewContext improvements', () => {
  function entry(spec: string, title: string, deviations: string[]): ImprovementEntry {
    return { ...improvementFinding(title, { deviations }), spec, id: title, reviewed: false };
  }

  async function gather(
    names: string[],
    improvements: ImprovementEntry[],
  ): ReturnType<typeof gatherReviewContext> {
    const config = loadConfig(dir);
    const { inputs, archived } = loadRunHistory(dir, config, names);
    return gatherReviewContext({
      repoRoot: dir,
      config,
      inputs,
      archived,
      entries: [],
      improvements,
      run,
    });
  }

  it('includes a live spec with improvements alone and resolves the deviations they explain', async () => {
    const config = loadConfig(dir);
    const [reported] = deviationEntries(loadRunHistory(dir, config, ['demo']).inputs);
    if (reported === undefined) throw new Error('fixture has no deviation');
    const improvement = entry('demo', 'Move rule checks behind RulesPolicy', [
      deviationId(reported),
      'a1b2c3d4e5f6',
    ]);

    const { specs } = await gather(['demo'], [improvement]);

    expect(specs).toHaveLength(1);
    expect(specs[0]?.tasks).toEqual([]);
    expect(specs[0]?.improvements).toEqual([
      {
        entry: improvement,
        explains: [
          { id: deviationId(reported), deviation: reported },
          { id: 'a1b2c3d4e5f6', deviation: null },
        ],
      },
    ]);
  });

  it('includes an archived spec with improvements alone', async () => {
    const archivedDeviation: DeviationEntry = {
      spec: 'old',
      task: 'OLD-1',
      kind: 'test-trap',
      decision: null,
      what: 'mocked the payment gateway twice',
      why: 'the client has no seam',
      question: null,
      reviewed: true,
    };
    writeArchivedHistory(dir, 'old', [archivedDeviation]);
    const improvement = entry('old', 'Give the payment client a seam', [
      deviationId(archivedDeviation),
    ]);

    const { specs } = await gather(['old'], [improvement]);

    expect(specs.map((s) => [s.name, s.location.kind])).toEqual([['old', 'archived']]);
    expect(specs[0]?.tasks).toEqual([]);
    expect(specs[0]?.improvements[0]?.explains).toEqual([
      { id: deviationId(archivedDeviation), deviation: archivedDeviation },
    ]);
  });

  it('leaves out specs without deviations, ADRs or improvements, as before', async () => {
    writeArchivedHistory(dir, 'old', []);
    const { specs } = await gather(['demo', 'old'], [entry('other', 'Unrelated', [])]);
    expect(specs).toEqual([]);
  });
});

describe('readmeFacts', () => {
  it('takes the prefix of the longest decision log and copes with a README without tables', () => {
    const readme = [
      '| SRD-40 | Quoted from specrun |',
      '| TRD-1 | a |',
      '| TRD-2 | b |',
      '| TRD-3 | c |',
    ].join('\n');
    expect(readmeFacts(readme, new Set(['SRD-40'])).next.decision).toBe('TRD-4');
    expect(readmeFacts(readme, new Set(['SRD-40'])).decisions).toEqual([
      '| SRD-40 | Quoted from specrun |',
    ]);
    expect(readmeFacts(null, new Set())).toEqual({
      decisions: [],
      lastRow: { decision: null, question: null },
      next: { decision: null, question: null },
    });
  });
});

describe('gatherReviewContext spec of run --all', () => {
  async function gatherShared(): Promise<ReviewLocation | undefined> {
    const config = loadConfig(dir);
    const shared = join(dir, '.specrun', 'worktrees', '.all');
    cpSync(join(dir, 'specrun', 'specs'), join(shared, 'specrun', 'specs'), { recursive: true });
    writeFileSync(
      join(shared, 'specrun', 'specs', 'demo', 'events.jsonl'),
      eventLine({
        t: 'run.started',
        spec: 'demo',
        branch: 'specrun/all',
        base: 'main',
        version: '1.0.0',
        options: {},
      }),
    );
    writeAdrOfSpecs(shared, config, 'use-shared-adr', 'proposed', ['demo']);
    const { inputs, archived } = loadRunHistory(dir, config, []);
    const { specs } = await gatherReviewContext({
      repoRoot: dir,
      config,
      inputs,
      archived,
      entries: [],
      improvements: [],
      run,
    });
    return specs[0]?.location;
  }

  it('names the shared branch and reports null while it does not exist', async () => {
    expect(await gatherShared()).toMatchObject({ branch: 'specrun/all', merged: null });
  });

  it('reports whether the shared branch is an ancestor of HEAD', async () => {
    sh(dir, 'branch', 'specrun/all');
    expect(await gatherShared()).toMatchObject({ branch: 'specrun/all', merged: true });
  });
});
