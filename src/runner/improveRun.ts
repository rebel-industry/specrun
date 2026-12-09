import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import type { Improvement, ImproveStats, NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { EVENTS_FILE, createEventStore, type EventStore } from '../events/eventStore.js';
import { deriveState } from '../events/taskState.js';
import { createGit, type Git } from '../git/git.js';
import {
  CHECKOUT_LOCK,
  specWorkspace,
  sharedWorktreePath,
  SHARED_ID,
} from '../workspace/specWorkspace.js';
import { worktreePath } from '../git/worktree.js';
import { NO_USAGE_STORE } from '../limits/usageStore.js';
import type { UsageSnapshot } from '../limits/usage.js';
import type { ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE, renderProgress } from '../progress/renderProgress.js';
import type { CumulativeTotals, SegmentResult, SessionObserver } from '../session/agentSession.js';
import {
  buildImprovePrompt,
  improveErrorRetryPrompt,
  improveLimitResumePrompt,
  improveReminderPrompt,
  loadImprovePromptParts,
  type ImproveContext,
  type ImprovePromptParts,
  type ImproveSpecContext,
} from '../session/improvePrompt.js';
import type { ReportedImprovement } from '../session/specrunTools.js';
import { isTransientError, TRANSIENT_WAITS_MS } from '../session/transientError.js';
import { loadSpec, type LoadedSpec } from '../spec/loadSpec.js';
import { deviationEntries, deviationId } from '../stats/aggregate.js';
import { createAccountPool, type RunAccount } from './accountPool.js';
import { acquireLock, isProcessAlive, lockFile, type Lock } from './lock.js';
import { IMPROVE_ACTIVITY } from './reporter.js';
import { toolDetail, type RunSpecDeps } from './runSpec.js';
import { NO_STOP } from './stopRequest.js';

export interface ImproveRunOptions {
  /** The run's specs in run order; the last one owns the session (IMD-18). */
  specs: readonly [string, ...string[]];
  /** `--model`; default `models.strong` (IMD-13). */
  modelOverride?: string;
  /** MAD-7 / MAD-10: move past an account that only has to wait. Default: false. */
  burn?: boolean;
}

/** Like `RunSpecDeps`; `session` is the improve session (`createImproveSdkSession`). */
export type ImproveRunDeps = Pick<
  RunSpecDeps,
  | 'repoRoot'
  | 'config'
  | 'session'
  | 'run'
  | 'clock'
  | 'accounts'
  | 'reporter'
  | 'signal'
  | 'stop'
  | 'pid'
  | 'isAlive'
  | 'usageStore'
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

/** How the session loop ended; `weekly`: every account is weekly-low. */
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

/** What the session reached over all its segments. */
interface SessionProgress {
  sessionId: string | null;
  segments: number;
  account: string | null;
  stats: ImproveStats;
}

// The run log files a task commit carries; not part of the task's own changes.
const LOG_FILES = /(^|\/)(PROGRESS\.md|events\.jsonl)$/;

const WEEKLY_LOW = 'weekly usage left below the minimum';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

function addSegment(stats: ImproveStats, segment: SegmentResult['stats']): ImproveStats {
  return {
    turns: stats.turns + segment.turns,
    peakContext: Math.max(stats.peakContext, segment.peakContext),
    inputTokens: stats.inputTokens + segment.inputTokens,
    outputTokens: stats.outputTokens + segment.outputTokens,
    cacheRead: stats.cacheRead + segment.cacheRead,
    cacheWrite: stats.cacheWrite + segment.cacheWrite,
    costUsd: stats.costUsd + segment.costUsd,
    durationMs: stats.durationMs + segment.durationMs,
  };
}

/** The workspace the run used: the shared worktree for several specs (SRD-31). */
function workspaceOf(
  deps: ImproveRunDeps,
  owner: string,
  specs: number,
): { cwd: string; shared: boolean } {
  const { repoRoot, config } = deps;
  const shared = specs > 1 || specWorkspace({ repoRoot, config }, owner).shared;
  if (!config.worktree) return { cwd: repoRoot, shared };
  return { cwd: shared ? sharedWorktreePath(repoRoot) : worktreePath(repoRoot, owner), shared };
}

/** The same locks a run of these specs takes, in the same order. */
function takeLocks(deps: ImproveRunDeps, specs: readonly string[], shared: boolean): Lock[] {
  const { repoRoot } = deps;
  const take = (name: string): Lock =>
    acquireLock(lockFile(repoRoot, name), deps.pid ?? process.pid, deps.isAlive ?? isProcessAlive);
  const names = [
    ...specs,
    ...(shared ? [SHARED_ID] : []),
    ...(deps.config.worktree ? [] : [CHECKOUT_LOCK]),
  ];
  const locks: Lock[] = [];
  try {
    for (const name of names) locks.push(take(name));
  } catch (error) {
    for (const lock of locks.reverse()) lock.release();
    throw error;
  }
  return locks;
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

/**
 * IMD-12 – IMD-18: the unattended improve session on the run's finished specs. The caller checks
 * that every task is done and no stop was requested; this checks the clean tree and the weekly
 * limit. Its work never reaches the branch: an agent commit is undone and leftover changes are
 * parked. Never throws: every failure is a result.
 */
export async function improveRun(
  options: ImproveRunOptions,
  deps: ImproveRunDeps,
): Promise<ImproveRunResult> {
  const { reporter } = deps;
  const owner = options.specs[options.specs.length - 1] ?? options.specs[0];
  const { cwd, shared } = workspaceOf(deps, owner, options.specs.length);
  let locks: Lock[] = [];
  try {
    locks = takeLocks(deps, options.specs, shared);
    return await improveIn(options, deps, { owner, cwd });
  } catch (error) {
    if (isAbort(error) || deps.signal.aborted) return { kind: 'interrupted' };
    const why = errorMessage(error);
    reporter.log('warn', `improve failed: ${why}`);
    return { kind: 'failed', why };
  } finally {
    for (const lock of locks.reverse()) lock.release();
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
  const appendTo =
    (log: SpecLog) =>
    (event: NewEvent): SpecrunEvent => {
      const saved = log.store.append(event);
      reporter.event(saved);
      return saved;
    };

  const context: ImproveContext = { specs: [] };
  for (const log of logs) context.specs.push(await specContext(log, cwd, deps.run));
  const prompt = buildImprovePrompt(context, deps.promptParts ?? loadImprovePromptParts());
  const model = options.modelOverride ?? config.models.strong;
  const head = await git.head();

  const progress: SessionProgress = {
    sessionId: null,
    segments: 0,
    account: null,
    stats: {
      turns: 0,
      peakContext: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0,
      durationMs: 0,
    },
  };
  let end: SessionEnd;
  try {
    end = await runSegments({
      deps,
      git,
      head,
      cwd,
      owner,
      model,
      prompt,
      progress,
      append: appendTo(ownerLog),
      burn: options.burn ?? false,
      phase: {
        kind: 'improve',
        specs: [...options.specs],
        deviations: context.specs.reduce((sum, spec) => sum + spec.deviations.length, 0),
      },
    });
  } catch (error) {
    end =
      isAbort(error) || deps.signal.aborted
        ? { kind: 'interrupted' }
        : { kind: 'failed', why: errorMessage(error) };
  }

  const names = new Set(options.specs);
  const improvements =
    end.kind === 'reported'
      ? end.improvements.map((found) => ({
          ...found,
          spec: names.has(found.spec) ? found.spec : owner,
        }))
      : [];
  // A weekly-low skip before any segment ran is no session: nothing to record.
  const ran = !(end.kind === 'weekly' && progress.segments === 0);
  if (ran) {
    for (const log of logs) {
      appendTo(log)(
        finishedEvent(end, log.name === owner, { model, progress, improvements, spec: log.name }),
      );
    }
  }
  // IMD-16 / SRD-22: the log is committed first, so parking takes only the agent's work.
  for (const log of logs) await commitLog(log, git, config.commitTrailers);
  await parkLeftovers(git, owner, reporter);

  switch (end.kind) {
    case 'reported':
      return { kind: 'reported', improvements, costUsd: progress.stats.costUsd };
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

function skipped(deps: ImproveRunDeps, reason: string): ImproveRunResult {
  deps.reporter.log('warn', `improve skipped — ${reason}`);
  return { kind: 'skipped', reason };
}

/** IMD-18: one per spec; only the owner's carries the stats, so the cost counts once. */
function finishedEvent(
  end: SessionEnd,
  isOwner: boolean,
  facts: {
    model: string;
    progress: SessionProgress;
    improvements: readonly ReportedImprovement[];
    spec: string;
  },
): NewEvent {
  const { progress } = facts;
  const { outcome, error } = outcomeOf(end);
  const improvements: Improvement[] = facts.improvements
    .filter((found) => found.spec === facts.spec)
    .map(({ spec: _spec, ...finding }) => finding);
  return {
    t: 'improve.finished',
    outcome,
    ...(error === null ? {} : { error }),
    sessionId: progress.sessionId,
    model: facts.model,
    ...(progress.account === null ? {} : { account: progress.account }),
    improvements,
    stats: isOwner && progress.segments > 0 ? progress.stats : null,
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

interface SegmentLoop {
  deps: ImproveRunDeps;
  git: Git;
  /** HEAD before the session: an agent commit is reset to it. */
  head: string;
  cwd: string;
  owner: string;
  model: string;
  /** The full first prompt. */
  prompt: string;
  /** Updated after every segment, so the totals survive a throw. */
  progress: SessionProgress;
  /** Into the owner's log, without `task`. */
  append: (event: NewEvent) => SpecrunEvent;
  phase: { kind: 'improve'; specs: string[]; deviations: number };
  burn: boolean;
}

/** IMD-17: segments until the report, a failure, a stop or an abort. */
async function runSegments(loop: SegmentLoop): Promise<SessionEnd> {
  const { deps, git, head, progress } = loop;
  const { config, clock, reporter, signal, repoRoot } = deps;
  const stop = deps.stop ?? NO_STOP;
  const pool = createAccountPool({
    accounts: deps.accounts,
    burn: loop.burn,
    clock,
    usageStore: deps.usageStore ?? NO_USAGE_STORE,
    reporter,
    stop,
    signal,
    append: loop.append,
  });
  // A stop request ends only this session; the run's own work is already done.
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const unsubscribe = stop.onRequest(abort);

  let previous: CumulativeTotals | null = null;
  let segment = 0;
  let followUp: string | null = null;
  let reminded = false;
  let errorRetries = 0;
  try {
    for (;;) {
      if (signal.aborted) return { kind: 'interrupted' };
      if (stop.requested) return { kind: 'stopped' };
      const pause = await pool.pauseCheck(null, progress.account);
      if (pause === 'stop') return { kind: 'weekly' };
      if (pause === 'stopped') return { kind: 'stopped' };
      const account: RunAccount = pause;
      pool.switchTo(null, account);
      progress.account = account.name;
      // Without a session id there is nothing to resume: start over with the full prompt.
      const resume = progress.sessionId;
      const text =
        resume === null || followUp === null
          ? followUp === null
            ? loop.prompt
            : `${loop.prompt}\n${followUp}\n`
          : followUp;
      reporter.phase(loop.phase);

      const base = { turns: progress.stats.turns, costUsd: progress.stats.costUsd };
      const seen: { snapshot: UsageSnapshot | null; turns: number } = { snapshot: null, turns: 0 };
      const observer: SessionObserver = {
        onToolUse: (tool, input) =>
          reporter.activity({ task: IMPROVE_ACTIVITY, tool, detail: toolDetail(input) }),
        onUsage: (snapshot) => (seen.snapshot = snapshot),
        onTurn: (turn) => {
          seen.turns += 1;
          reporter.turn({
            task: IMPROVE_ACTIVITY,
            turns: base.turns + seen.turns,
            context: turn.context,
            costUsd: base.costUsd,
          });
        },
      };
      if (resume === null) segment = 0;
      const thisSegment = segment;
      const result = await deps.session.run(
        {
          prompt: text,
          cwd: loop.cwd,
          model: loop.model,
          maxTurns: config.maxTurns,
          resumeSessionId: resume,
          previous: resume === null ? null : previous,
          transcriptFile: (id) =>
            join(
              config.transcriptsDir,
              basename(repoRoot),
              loop.owner,
              'improve',
              `${id}-${thisSegment}.jsonl.gz`,
            ),
          signal: controller.signal,
          env: account.env,
          compaction: null,
        },
        observer,
      );
      progress.segments += 1;
      segment += 1;
      progress.stats = addSegment(progress.stats, result.stats);
      progress.sessionId = result.sessionId ?? resume;
      previous = result.cumulative;
      if (seen.snapshot !== null) pool.recordSnapshot(account.name, seen.snapshot);
      await undoCommit(git, head, reporter);

      // RBD-24: only consecutive transient errors count against transientRetries.
      if (result.outcome !== 'error') errorRetries = 0;
      switch (result.outcome) {
        case 'interrupted':
          if (signal.aborted) return { kind: 'interrupted' };
          if (stop.requested) return { kind: 'stopped' };
          return { kind: 'failed', why: 'the session was interrupted' };
        case 'limit': {
          const hit = await pool.limitHit(null, account.name, result.limitResetsAt);
          if (hit === 'stop') return { kind: 'weekly' };
          if (hit === 'stopped') return { kind: 'stopped' };
          followUp = improveLimitResumePrompt();
          continue;
        }
        case 'no-call':
          if (reminded) {
            return {
              kind: 'failed',
              why: 'ended without calling report_improvements, also after a reminder',
            };
          }
          reminded = true;
          followUp = improveReminderPrompt();
          continue;
        case 'max-turns':
          return { kind: 'failed', why: `reached maxTurns (${config.maxTurns})` };
        case 'blocked':
          return { kind: 'failed', why: 'the session ended blocked' };
        case 'error': {
          const error = result.error ?? 'session failed';
          if (!isTransientError(error) || errorRetries >= config.transientRetries) {
            return { kind: 'failed', why: error };
          }
          const waitMs =
            TRANSIENT_WAITS_MS[Math.min(errorRetries, TRANSIENT_WAITS_MS.length - 1)] ?? 0;
          errorRetries += 1;
          reporter.log(
            'warn',
            `improve session error (${shorten(error)}), retry ${errorRetries}/${config.transientRetries} in ${waitMs / 1000} s`,
          );
          const until = new Date(clock.now().getTime() + waitMs);
          if ((await pool.wait(null, account.name, 'error-retry', until)) === 'stopped') {
            return { kind: 'stopped' };
          }
          followUp = improveErrorRetryPrompt(error);
          continue;
        }
        case 'completed':
          if (result.toolCall?.tool === 'report_improvements') {
            return { kind: 'reported', improvements: result.toolCall.improvements };
          }
          return { kind: 'failed', why: 'completed without a report_improvements call' };
      }
    }
  } finally {
    signal.removeEventListener('abort', abort);
    unsubscribe();
  }
}

/** SRD-6: the runner owns git — an agent commit is undone, its changes kept for parking. */
async function undoCommit(
  git: Git,
  head: string,
  reporter: ImproveRunDeps['reporter'],
): Promise<void> {
  const after = await git.head();
  if (after === head) return;
  await git.resetSoft(head);
  reporter.log(
    'warn',
    `improve session moved HEAD ${head.slice(0, 7)} → ${after.slice(0, 7)}; soft-reset`,
  );
}
