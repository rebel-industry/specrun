import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Improvement, NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { EVENTS_FILE, createEventStore, type EventStore } from '../events/eventStore.js';
import { deriveState, FRESH_ENTRY } from '../events/taskState.js';
import { createGit, type Git } from '../git/git.js';
import { acquireRunLocks, sharedWorkspace, specWorkspace } from '../workspace/specWorkspace.js';
import type { ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE, renderProgress } from '../progress/renderProgress.js';
import {
  buildImprovePrompt,
  loadImprovePromptParts,
  type ImproveContext,
  type ImprovePromptParts,
  type ImproveSpecContext,
} from '../session/improvePrompt.js';
import type { PromptParts } from '../session/buildPrompt.js';
import type { DriveResult, DriveTotals } from '../session/sessionDriver.js';
import type { ReportedImprovement } from '../session/specrunTools.js';
import { loadSpec, type LoadedSpec } from '../spec/loadSpec.js';
import { specProjects } from '../spec/specProjects.js';
import { deviationEntries, deviationId } from '../stats/aggregate.js';
import { finalVerifySteps, type ProjectScope } from '../verify/verify.js';
import type { Lock } from './lock.js';
import type { RunSpecDeps } from './runSpec.js';

export interface ImproveRunOptions {
  /** The run's specs in run order; the last one owns the session (IMD-18). */
  specs: readonly [string, ...string[]];
  /** `--model`; default `models.strong` (IMD-13). */
  modelOverride?: string;
}

/** Like `RunSpecDeps`; the session runs through the run's `driver` (DSD-12). */
export type ImproveRunDeps = Pick<
  RunSpecDeps,
  | 'repoRoot'
  | 'config'
  | 'driver'
  | 'run'
  | 'clock'
  | 'reporter'
  | 'signal'
  | 'stop'
  | 'pid'
  | 'isAlive'
> & {
  /** The fixed prompt texts; default: read from the shipped files. */
  promptParts?: ImprovePromptParts;
};

/**
 * `reported`: the findings, each with a spec of the run (an unknown one is the owner's).
 * `skipped` is already logged (`improve skipped — <reason>`). `failed` is logged only when no
 * `improve.finished` event was written (locks, setup); otherwise that event's line reports it (IMD-34).
 */
export type ImproveRunResult =
  | { kind: 'reported'; improvements: ReportedImprovement[]; costUsd: number }
  | { kind: 'skipped'; reason: string }
  | { kind: 'failed'; why: string }
  | { kind: 'stopped' }
  | { kind: 'interrupted' };

/** How the session ended; `weekly`: every account is weekly-low. */
type SessionEnd =
  | { kind: 'reported'; improvements: ReportedImprovement[] }
  | { kind: 'failed'; why: string }
  | { kind: 'stopped' }
  | { kind: 'interrupted' }
  | { kind: 'weekly' };

/** One spec of the run and its log in the workspace. */
interface SpecLog {
  name: string;
  loaded: LoadedSpec;
  store: EventStore;
  progressFile: string;
  /** Relative to the workspace: what its run log commit takes. */
  logPaths: string[];
}

// The run log files a task commit carries; not part of the task's own changes.
const LOG_FILES = /(^|\/)(PROGRESS\.md|events\.jsonl)$/;

const WEEKLY_LOW = 'weekly usage left below the minimum';

// The improve prompt has none of a task prompt's parts.
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** The workspace the run used: the shared worktree for several specs (SRD-31). */
function workspaceOf(
  deps: ImproveRunDeps,
  owner: string,
  specs: number,
): { cwd: string; shared: boolean } {
  const { repoRoot, config } = deps;
  const workspace = specWorkspace({ repoRoot, config }, owner);
  const shared = specs > 1 || workspace.shared;
  if (!config.worktree) return { cwd: repoRoot, shared };
  return { cwd: shared ? sharedWorkspace({ repoRoot, config }).path : workspace.path, shared };
}

/** Changed files of a commit without the run log. */
async function commitFiles(run: ProcessRunner, cwd: string, sha: string): Promise<string[]> {
  const result = await run('git', ['show', '--format=', '--name-only', sha], { cwd });
  if (result.code !== 0) return [];
  return result.stdout.split('\n').filter((path) => path !== '' && !LOG_FILES.test(path));
}

/** IMD-14: done tasks with their commits and files, and every deviation (reviewed ones too). */
async function specContext(
  log: SpecLog,
  cwd: string,
  run: ProcessRunner,
): Promise<ImproveSpecContext> {
  const { spec, dir } = log.loaded;
  const events = log.store.read().events;
  const state = deriveState(spec, events);
  const tasks: ImproveSpecContext['tasks'] = [];
  for (const task of spec.tasks) {
    const current = state.tasks.get(task.id);
    if (current?.status !== 'done' || current.commit === null) continue;
    const files = await commitFiles(run, cwd, current.commit);
    tasks.push({ id: task.id, title: task.title, commit: current.commit, files });
  }
  const deviations = deviationEntries([{ name: log.name, spec, state, events }]).map((entry) => ({
    id: deviationId(entry),
    task: entry.task,
    kind: entry.kind,
    what: entry.what,
    why: entry.why,
    question: entry.question,
  }));
  return {
    name: log.name,
    title: spec.title,
    readmePath: relative(cwd, join(dir, 'README.md')),
    tasks,
    deviations,
  };
}

/** The projects of every spec of the run; null as soon as one spec covers the whole repo. */
function projectsOf(logs: readonly SpecLog[]): ProjectScope {
  const projects = new Set<string>();
  for (const log of logs) {
    const own = specProjects(log.loaded.spec);
    if (own === null) return null;
    for (const project of own) projects.add(project);
  }
  return [...projects];
}

/**
 * IMD-12 – IMD-18: the unattended improve session on the run's finished specs. The caller checks
 * that every task is done and no stop was requested; this checks the clean tree, the driver the
 * weekly limit. Its work never reaches the branch: the driver undoes an agent commit and leftover
 * changes are parked. Never throws: every failure is a result.
 */
export async function improveRun(
  options: ImproveRunOptions,
  deps: ImproveRunDeps,
): Promise<ImproveRunResult> {
  const { reporter } = deps;
  const owner = options.specs[options.specs.length - 1] ?? options.specs[0];
  const { cwd, shared } = workspaceOf(deps, owner, options.specs.length);
  let locks: Lock | null = null;
  try {
    locks = acquireRunLocks(
      {
        repoRoot: deps.repoRoot,
        config: deps.config,
        ...(deps.pid === undefined ? {} : { pid: deps.pid }),
        ...(deps.isAlive === undefined ? {} : { isAlive: deps.isAlive }),
      },
      { specs: options.specs, shared },
    );
    return await improveIn(options, deps, { owner, cwd });
  } catch (error) {
    if (isAbort(error) || deps.signal.aborted) return { kind: 'interrupted' };
    const why = errorMessage(error);
    reporter.log('warn', `improve failed: ${why}`);
    return { kind: 'failed', why };
  } finally {
    locks?.release();
  }
}

async function improveIn(
  options: ImproveRunOptions,
  deps: ImproveRunDeps,
  where: { owner: string; cwd: string },
): Promise<ImproveRunResult> {
  const { repoRoot, config, reporter, clock } = deps;
  const { owner, cwd } = where;
  const git = createGit(cwd, deps.run);
  // IMD-16: changes in the tree couldn't be told apart from the agent's.
  if (!(await git.isClean())) {
    const place = config.worktree ? relative(repoRoot, cwd) : 'the main checkout';
    return skipped(deps, `uncommitted changes in ${place}`);
  }

  const runId = randomUUID();
  const logs = options.specs.map((name): SpecLog => {
    const loaded = loadSpec(cwd, config, name);
    const eventsFile = join(loaded.dir, EVENTS_FILE);
    const progressFile = join(loaded.dir, PROGRESS_FILE);
    const store = createEventStore({
      file: eventsFile,
      runId,
      clock,
      onWarning: (message) => reporter.log('warn', message),
    });
    return {
      name,
      loaded,
      store,
      progressFile,
      logPaths: [relative(cwd, eventsFile), relative(cwd, progressFile)],
    };
  });
  const ownerLog = logs.find((log) => log.name === owner) ?? logs[logs.length - 1];
  if (ownerLog === undefined) throw new Error('improve needs at least one spec');
  // DSD-9: only the owner's events reach the reporter, so the session reports once.
  const appendToOwner = (event: NewEvent): SpecrunEvent => {
    const saved = ownerLog.store.append(event);
    reporter.event(saved);
    return saved;
  };

  const context: ImproveContext = { specs: [] };
  for (const log of logs) context.specs.push(await specContext(log, cwd, deps.run));
  const prompt = buildImprovePrompt(context, deps.promptParts ?? loadImprovePromptParts());
  const model = options.modelOverride ?? config.models.strong;

  let result: DriveResult<ReportedImprovement[]> | null = null;
  let end: SessionEnd;
  try {
    result = await deps.driver.drive({
      scope: {
        kind: 'improve',
        owner,
        phase: {
          kind: 'improve',
          specs: [...options.specs],
          deviations: context.specs.reduce((sum, spec) => sum + spec.deviations.length, 0),
        },
      },
      cwd,
      model,
      config: () => config,
      prompt: () => ({ text: prompt, parts: NO_PARTS }),
      compactAt: null,
      entry: FRESH_ENTRY,
      log: appendToOwner,
      verifyCommands: finalVerifySteps(config, projectsOf(logs)).map((step) => step.command),
      settle: (improvements) => Promise.resolve({ kind: 'done', value: improvements }),
    });
    end = endOf(result);
  } catch (error) {
    end =
      isAbort(error) || deps.signal.aborted
        ? { kind: 'interrupted' }
        : { kind: 'failed', why: errorMessage(error) };
  }
  const totals = result?.totals ?? null;

  const names = new Set(options.specs);
  const improvements =
    end.kind === 'reported'
      ? end.improvements.map((found) => ({
          ...found,
          spec: names.has(found.spec) ? found.spec : owner,
        }))
      : [];
  // A weekly-low skip before any segment ran is no session: nothing to record.
  const ran = !(end.kind === 'weekly' && (totals?.segments ?? 0) === 0);
  if (ran) {
    for (const log of logs) {
      const event = finishedEvent(end, { model, totals, improvements, spec: log.name });
      if (log === ownerLog) appendToOwner(event);
      else log.store.append(event);
    }
  }
  // IMD-16 / SRD-22: the log is committed first, so parking takes only the agent's work.
  for (const log of logs) await commitLog(log, git, config.commitTrailers);
  await parkLeftovers(git, owner, reporter);

  switch (end.kind) {
    case 'reported':
      return { kind: 'reported', improvements, costUsd: totals?.costUsd ?? 0 };
    case 'weekly':
      if (!ran) return skipped(deps, 'weekly limit');
      // The owner's improve.finished event line is the only failure line (IMD-34).
      return { kind: 'failed', why: WEEKLY_LOW };
    case 'failed':
      return { kind: 'failed', why: end.why };
    case 'stopped':
    case 'interrupted':
      return { kind: end.kind };
  }
}

function endOf(result: DriveResult<ReportedImprovement[]>): SessionEnd {
  switch (result.kind) {
    case 'settled':
      return { kind: 'reported', improvements: result.value };
    case 'failed':
      return { kind: 'failed', why: result.cause.reason };
    case 'weekly':
    case 'stopped':
    case 'interrupted':
      return { kind: result.kind };
  }
}

function skipped(deps: ImproveRunDeps, reason: string): ImproveRunResult {
  deps.reporter.log('warn', `improve skipped — ${reason}`);
  return { kind: 'skipped', reason };
}

/** IMD-18: one per spec with its findings; the cost lives in the owner's session events (DSD-9). */
function finishedEvent(
  end: SessionEnd,
  facts: {
    model: string;
    /** Null when the drive threw. */
    totals: DriveTotals | null;
    improvements: readonly ReportedImprovement[];
    spec: string;
  },
): NewEvent {
  const { totals } = facts;
  const { outcome, error } = outcomeOf(end);
  const improvements: Improvement[] = facts.improvements
    .filter((found) => found.spec === facts.spec)
    .map(({ spec: _spec, ...finding }) => finding);
  const account = totals?.account ?? null;
  return {
    t: 'improve.finished',
    outcome,
    ...(error === null ? {} : { error }),
    sessionId: totals?.sessionId ?? null,
    model: facts.model,
    ...(account === null ? {} : { account }),
    improvements,
    stats: null,
  };
}

/** An abort has no outcome of its own: it is a stop the user didn't wait for. */
function outcomeOf(end: SessionEnd): {
  outcome: 'reported' | 'failed' | 'stopped';
  error: string | null;
} {
  switch (end.kind) {
    case 'reported':
      return { outcome: 'reported', error: null };
    case 'stopped':
      return { outcome: 'stopped', error: null };
    case 'interrupted':
      return { outcome: 'stopped', error: 'interrupted' };
    case 'weekly':
      return { outcome: 'failed', error: WEEKLY_LOW };
    case 'failed':
      return { outcome: 'failed', error: end.why };
  }
}

/** SRD-24: events and PROGRESS.md only. */
async function commitLog(
  log: SpecLog,
  git: Git,
  trailers: Parameters<Git['commitPaths']>[0]['trailers'],
): Promise<void> {
  const { spec } = log.loaded;
  writeFileSync(log.progressFile, renderProgress(spec, deriveState(spec, log.store.read().events)));
  await git.commitPaths(
    { subject: `chore(specrun): ${log.name} run log`, body: '', trailers },
    log.logPaths,
  );
}

/** IMD-16: whatever the session left in the tree is kept aside, never on the branch. */
async function parkLeftovers(
  git: Git,
  owner: string,
  reporter: ImproveRunDeps['reporter'],
): Promise<void> {
  const leftovers = await git.changedFiles('HEAD');
  if (leftovers.length === 0) return;
  const ref = `refs/specrun/parked/${owner}/improve`;
  await git.parkChanges(ref, `specrun: parked improve session\n\nChanged: ${leftovers.join(', ')}`);
  reporter.log(
    'warn',
    `improve session changed ${leftovers.join(', ')}; parked under ${ref}, nothing reached the branch`,
  );
}
