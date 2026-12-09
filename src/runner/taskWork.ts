import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeDiff, type ConfigDiff } from '../config/configDiff.js';
import type { Config } from '../config/configSchema.js';
import { CONFIG_FILE } from '../config/loadConfig.js';
import type {
  CompleteTaskPayload,
  EventOf,
  NewEvent,
  SpecrunEvent,
} from '../events/eventSchema.js';
import {
  isLastOpenTask,
  type SpecState,
  type TaskBlock,
  type TaskCompletion,
} from '../events/taskState.js';
import { buildCommitMessage } from '../git/commitMessage.js';
import { createGit, type Git } from '../git/git.js';
import { writeIndexes } from '../index/syncIndex.js';
import type { ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE, renderProgress } from '../progress/renderProgress.js';
import { verifyFailedPrompt } from '../session/followUps.js';
import type { LoadedSpec } from '../spec/loadSpec.js';
import type { SpecTask } from '../spec/specSchema.js';
import { specProjects, taskProjects } from '../spec/specProjects.js';
import { runVerify, verifySteps, type VerifyResult } from '../verify/verify.js';
import type { VerifyLock } from '../verify/verifyLock.js';
import {
  configDeviation,
  invalidConfigResult,
  propagateConfig,
  readWorktreeConfig,
  unknownKeysPropagation,
  type Propagation,
  type WorktreeConfig,
} from './configChange.js';
import type { RunPhase, RunReporter } from './reporter.js';
import type { WorktreeConfigValidator } from './selfHosted.js';

export interface TaskWorkDeps {
  /** Where the task's work lives: the spec's worktree, or the main checkout. */
  worktree: string;
  /** Main checkout: a committed config change is cherry-picked onto its branch (SRD-41). */
  repoRoot: string;
  /** The worktree's copy of the spec. */
  spec: LoadedSpec;
  /** The committed config the run starts with. */
  config: Config;
  git: Git;
  run: ProcessRunner;
  append: (event: NewEvent) => SpecrunEvent;
  currentState: () => SpecState;
  reporter: RunReporter;
  /** Aborts a wait for the verify lock. */
  signal: AbortSignal;
  /** CTD-11: one verify at a time on the machine. Default: nothing is locked. */
  verifyLock?: VerifyLock;
  validateWorktreeConfig: WorktreeConfigValidator;
  /** SRD-41: a task's config change was committed. */
  onConfigChange?: (config: Config) => void;
  /** The run log (events and PROGRESS.md), relative to the worktree. */
  logPaths: readonly string[];
  /** Verify logs; outside the worktree, so they never end up in a task commit. */
  logDir: string;
  /** Whether the work is in a worktree of its own: otherwise a config commit is already in place. */
  worktrees: boolean;
}

/**
 * How a completion is settled. `session`: reported in this run's session — `task.completed` is
 * logged and the fix rounds since `begin` count. `re-verify`: a plain run's re-verify of a
 * verify-blocked task, no fix round (RBD-4). `verify`: a completion verified without its session
 * (interrupted after complete_task, or a verify block with --retry-blocked) — a fresh budget.
 */
export type SettleMode = 'session' | 're-verify' | 'verify';

export type Settlement =
  | { kind: 'committed'; commit: string }
  | { kind: 'fix'; prompt: string }
  | { kind: 'blocked'; step: string };

export type BlockCause = {
  source: EventOf<'task.blocked'>['source'];
  reason: string;
  kind?: string;
};

export type Restore =
  { kind: 'restored'; conflicts: string[] } | { kind: 'conflict'; conflicts: string[] };

export interface TaskWork {
  /** The config in force: the committed one plus the running task's uncommitted change (SRD-41). */
  config(): Config;
  /** Starts a task's fix-round count. */
  begin(task: string): void;
  /** SRD-41/42/6: config check, staged verify, then commit, a fix round or a block. */
  settle(task: SpecTask, completion: TaskCompletion, mode: SettleMode): Promise<Settlement>;
  /** SRD-22: logs the block, commits the run log, then parks the agent's work. */
  block(task: SpecTask, cause: BlockCause): Promise<void>;
  /**
   * RBD-6 / RBD-7: applies the parked work onto HEAD. A restore that keeps its conflicts
   * continues in a session, whatever `mode` asked for.
   */
  restore(
    task: SpecTask,
    ref: string,
    mode: 'verify' | 'session',
    onConflict: 'abort' | 'keep',
  ): Promise<Restore>;
  /** RBD-6: a plain run leaves conflicting parked work where it is and blocks again. */
  blockOnConflict(
    task: SpecTask,
    block: TaskBlock,
    ref: string,
    conflicts: readonly string[],
  ): void;
  /** SRD-24: events and PROGRESS.md only, so uncommitted agent work stays out of it. */
  commitRunLog(): Promise<string | null>;
}

type ConfigCheck = { change: WorktreeConfig; payload: CompleteTaskPayload };

/** The state as it will be once the commit is recorded, so the committed PROGRESS.md shows it done. */
function previewDone(state: SpecState, task: string, payload: CompleteTaskPayload): SpecState {
  const current = state.tasks.get(task);
  if (current === undefined) return state;
  const tasks = new Map(state.tasks);
  tasks.set(task, {
    ...current,
    status: 'done',
    resumeSessionId: null,
    lastCompleted: payload,
    block: null,
    parkedRef: null,
    completed: null,
  });
  return { ...state, tasks };
}

export function createTaskWork(deps: TaskWorkDeps): TaskWork {
  const { worktree, git, reporter, append, currentState } = deps;
  const loaded = deps.spec;
  const { spec } = loaded;
  const progressFile = join(loaded.dir, PROGRESS_FILE);
  // SRD-41: `committed` is the committed config; `inForce` includes the running task's
  // uncommitted change of specrun.config.json until it is committed or blocked.
  let committed = deps.config;
  let inForce = committed;
  let fixRounds = 0;

  const writeProgress = (state: SpecState): void =>
    writeFileSync(progressFile, renderProgress(spec, state));

  const parkedRefOf = (task: string): string => `refs/specrun/parked/${loaded.name}/${task}`;

  const commitRunLog = async (): Promise<string | null> => {
    writeProgress(currentState());
    const message = {
      subject: `chore(specrun): ${loaded.name} run log`,
      body: '',
      trailers: inForce.commitTrailers,
    };
    return git.commitPaths(message, deps.logPaths);
  };

  /** SRD-12: recorded only, never enforced. */
  const budgetCheck = (task: SpecTask): void => {
    const totals = currentState().tasks.get(task.id)?.totals;
    if (totals === undefined) return;
    const size = inForce.sizes[task.size];
    const maxTurns = size.turns[1];
    if (totals.turns <= maxTurns && totals.costUsd <= size.usd) return;
    append({
      t: 'budget.exceeded',
      task: task.id,
      size: task.size,
      turns: totals.turns,
      costUsd: totals.costUsd,
      limit: { turns: maxTurns, usd: size.usd },
    });
  };

  const commitTask = async (
    task: SpecTask,
    payload: CompleteTaskPayload,
    sessionId: string | null,
  ): Promise<string> => {
    reporter.phase({ kind: 'commit', task: task.id });
    budgetCheck(task);
    writeProgress(previewDone(currentState(), task.id, payload));
    writeIndexes(worktree, inForce);
    await git.addAll();
    const before = await git.head();
    const commit = await git.commit(
      buildCommitMessage({
        task: task.id,
        sessionId: sessionId ?? 'unknown',
        payload,
        trailers: inForce.commitTrailers,
      }),
    );
    const stat = await git.diffStat(before, commit);
    // Can't be part of the commit it names: goes into the next commit.
    append({ t: 'task.committed', task: task.id, commit, ...stat });
    // RBD-9: the work is committed, so its parked copy is no longer needed.
    await git.deleteRef(parkedRefOf(task.id));
    return commit;
  };

  /** SRD-41: committed on its own and cherry-picked, so the main checkout's config follows. */
  const commitConfig = async (
    task: SpecTask,
    diff: ConfigDiff,
    ignoredKeys: readonly string[],
  ): Promise<void> => {
    const commit = await git.commitPaths(
      {
        subject: `chore(specrun): update ${CONFIG_FILE} (${task.id})`,
        body: describeDiff(diff).join('\n'),
        trailers: inForce.commitTrailers,
      },
      [CONFIG_FILE],
    );
    if (commit === null) return;
    const propagation: Propagation = !deps.worktrees
      ? { status: 'in-place' }
      : (unknownKeysPropagation(ignoredKeys) ??
        (await propagateConfig(createGit(deps.repoRoot, deps.run), commit)));
    committed = inForce;
    deps.onConfigChange?.(inForce);
    append({ t: 'config.committed', task: task.id, commit, ...diff, propagation });
    if (propagation.status === 'skipped') {
      reporter.log(
        'warn',
        `${CONFIG_FILE} of ${task.id} not in the main checkout (${propagation.reason}); cherry-pick ${commit.slice(0, 7)} by hand`,
      );
    }
  };

  const block = async (task: SpecTask, cause: BlockCause): Promise<void> => {
    // A config change is parked with the rest of the work, so it is no longer in force.
    inForce = committed;
    budgetCheck(task);
    const ref = parkedRefOf(task.id);
    const work = (await git.changedFiles('HEAD')).filter((file) => !deps.logPaths.includes(file));
    append({
      t: 'task.blocked',
      task: task.id,
      reason: cause.reason,
      source: cause.source,
      ...(cause.kind === undefined ? {} : { kind: cause.kind }),
      ...(work.length === 0 ? {} : { parkedRef: ref }),
    });
    await commitRunLog();
    if (work.length > 0) {
      await git.parkChanges(ref, `specrun: parked ${task.id}\n\n${cause.reason}`);
    }
    reporter.log('warn', `${task.id} blocked (${cause.source}): ${cause.reason}`);
  };

  /** SRD-41: before verify, so a task that changes the verify steps is checked by them. */
  const checkConfig = async (reported: CompleteTaskPayload): Promise<ConfigCheck> => {
    const change = await readWorktreeConfig(worktree, git, committed, deps.validateWorktreeConfig);
    inForce = change.kind === 'changed' ? change.config : committed;
    const deviation = change.kind === 'changed' ? configDeviation(change.diff) : null;
    const payload =
      deviation === null
        ? reported
        : { ...reported, deviations: [...reported.deviations, deviation] };
    return { change, payload };
  };

  const reportChange = (task: SpecTask, change: WorktreeConfig): void => {
    if (change.kind !== 'invalid' && change.ignoredKeys.length > 0) {
      reporter.log(
        'info',
        `${task.id} sets ${CONFIG_FILE} keys this specrun build ignores: ${change.ignoredKeys.join(', ')}`,
      );
    }
    if (change.kind === 'changed') {
      reporter.log(
        'info',
        `${task.id} changed ${CONFIG_FILE}: ${describeDiff(change.diff).join('; ')}`,
      );
    }
  };

  /** SRD-42: the index holds the task's work while the steps run; reset before a fix session. */
  const verify = async (
    task: SpecTask,
    change: WorktreeConfig,
  ): Promise<{ result: VerifyResult; round: number; logFile: string; tree: string }> => {
    // RBD-22: rounds continue over every earlier verify of the task, so no log is overwritten.
    const round = currentState().tasks.get(task.id)?.nextVerifyRound ?? 0;
    // A step can tell its own changes (e.g. a regenerated file) from the agent's with `git diff`.
    // IXD-11: the index is written first, so a check step never sees a stale one.
    writeIndexes(worktree, inForce);
    await git.addAll();
    const tree = await git.writeTree();
    const logFile = join(deps.logDir, `${task.id}-verify-${round}-${tree.slice(0, 7)}.log`);
    try {
      if (change.kind === 'invalid') {
        return {
          result: await invalidConfigResult(change.problems, logFile),
          round,
          logFile,
          tree,
        };
      }
      // A new setup command (e.g. a first install) runs in the worktree before the checks.
      const setup =
        change.kind === 'changed' && change.diff.setupChanged && deps.worktrees
          ? inForce.setup
          : null;
      const steps = [
        ...(setup === null ? [] : [{ name: 'setup', command: setup }]),
        // MRD-7: the task's projects for its steps, the spec's for the checks of its result.
        ...verifySteps(inForce, {
          task: taskProjects(spec, task, inForce),
          final: isLastOpenTask(spec, currentState(), task.id) ? specProjects(spec) : 'skip',
        }),
      ];
      const verifyPhase: RunPhase = {
        kind: 'verify',
        task: task.id,
        round,
        steps: steps.map((step) => step.name),
      };
      const verifyLock = deps.verifyLock;
      if (verifyLock === undefined) reporter.phase(verifyPhase);
      const result = await runVerify({
        steps,
        cwd: worktree,
        logFile,
        run: deps.run,
        // CTD-10: inside the try, so an abort while waiting still resets the index.
        ...(verifyLock === undefined
          ? {}
          : {
              lock: async () => {
                const lock = await verifyLock.acquire({
                  signal: deps.signal,
                  onWait: (pid) => reporter.phase({ kind: 'verify-wait', task: task.id, pid }),
                  onWarning: (message) => reporter.log('warn', `${task.id}: ${message}`),
                });
                reporter.phase(verifyPhase);
                return lock;
              },
            }),
        onStep: (finished, next) =>
          reporter.phase({ kind: 'verify-step', task: task.id, finished, next }),
      });
      return { result, round, logFile, tree };
    } finally {
      // A fix session reads `git diff` for its whole work, not only what came after.
      await git.resetIndex();
    }
  };

  const settle = async (
    task: SpecTask,
    completion: TaskCompletion,
    mode: SettleMode,
  ): Promise<Settlement> => {
    // A fresh budget: the earlier rounds were spent on what made the task block.
    if (mode === 'verify') fixRounds = 0;
    const { change, payload } = await checkConfig(completion.payload);
    if (mode === 'session') {
      append({ t: 'task.completed', task: task.id, sessionId: completion.sessionId, payload });
    }
    reportChange(task, change);
    const { result, round, logFile, tree } = await verify(task, change);
    append({
      t: 'verify.finished',
      task: task.id,
      round,
      ok: result.ok,
      durationMs: result.durationMs,
      steps: result.steps,
      log: logFile,
      tree,
    });
    if (result.ok) {
      if (change.kind === 'changed') await commitConfig(task, change.diff, change.ignoredKeys);
      return { kind: 'committed', commit: await commitTask(task, payload, completion.sessionId) };
    }
    const budget = mode === 're-verify' ? 0 : inForce.verifyFixRounds;
    if (fixRounds < budget) {
      fixRounds += 1;
      return { kind: 'fix', prompt: verifyFailedPrompt(result.summary, fixRounds, budget) };
    }
    const failed = result.steps.find((step) => !step.ok)?.name ?? 'verify';
    const why = mode === 're-verify' ? 'on re-verify' : `after ${fixRounds} fix round(s)`;
    await block(task, {
      source: 'verify',
      reason: `verify step "${failed}" still failing ${why}; log: ${logFile}`,
    });
    return { kind: 'blocked', step: failed };
  };

  const restore = async (
    task: SpecTask,
    ref: string,
    mode: 'verify' | 'session',
    onConflict: 'abort' | 'keep',
  ): Promise<Restore> => {
    // The tree must be clean to apply the parked work.
    await commitRunLog();
    const { ok, conflicts } = await git.restoreParked(ref, onConflict);
    if (!ok) return { kind: 'conflict', conflicts };
    // Only once the work is in the tree.
    append({
      t: 'task.restored',
      task: task.id,
      parkedRef: ref,
      mode: conflicts.length > 0 ? 'session' : mode,
      conflicts,
    });
    return { kind: 'restored', conflicts };
  };

  const blockOnConflict = (
    task: SpecTask,
    taskBlock: TaskBlock,
    ref: string,
    conflicts: readonly string[],
  ): void => {
    append({
      t: 'task.blocked',
      task: task.id,
      reason: `parked work conflicts with HEAD (${conflicts.join(', ')})`,
      // Only verify-blocked tasks restore in a plain run; `manual` is not an event source.
      source: taskBlock.source === 'manual' ? 'verify' : taskBlock.source,
      ...(taskBlock.kind === null ? {} : { kind: taskBlock.kind }),
      parkedRef: ref,
    });
    reporter.log(
      'warn',
      `✗ ${task.id} parked work conflicts with HEAD (${conflicts.join(', ')}); stays blocked — resolve by hand, --retry-blocked, or set todo --discard-work`,
    );
  };

  return {
    config: () => inForce,
    begin: () => {
      fixRounds = 0;
    },
    settle,
    block,
    restore,
    blockOnConflict,
    commitRunLog,
  };
}
