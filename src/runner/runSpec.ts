import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describeDiff, type ConfigDiff } from '../config/configDiff.js';
import type { Config } from '../config/configSchema.js';
import { CONFIG_FILE } from '../config/loadConfig.js';
import type {
  CompleteTaskPayload,
  EventOf,
  NewEvent,
  SpecrunEvent,
} from '../events/eventSchema.js';
import { EVENTS_FILE, createEventStore } from '../events/eventStore.js';
import {
  deriveState,
  isLastOpenTask,
  lowestOpenPhase,
  nextAction,
  resumeEntry,
  runnableTasks,
  type SessionEntry,
  type SpecState,
  type TaskBlock,
  type TaskState,
} from '../events/taskState.js';
import { buildCommitMessage } from '../git/commitMessage.js';
import { createGit } from '../git/git.js';
import {
  acquireRunLocks,
  SHARED_BRANCH,
  SHARED_ID,
  specBranch,
} from '../workspace/specWorkspace.js';
import { ensureCheckout, ensureWorktree, type WorktreeStep } from '../git/worktree.js';
import type { Clock } from '../limits/clock.js';
import type { ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE, renderProgress } from '../progress/renderProgress.js';
import { buildPrompt, loadProtocol } from '../session/buildPrompt.js';
import { blockRetryPrompt, crashResumePrompt, verifyFailedPrompt } from '../session/followUps.js';
import type { SessionDriver } from '../session/sessionDriver.js';
import { writeIndexes } from '../index/syncIndex.js';
import { loadSpec, specDir } from '../spec/loadSpec.js';
import type { SpecTask } from '../spec/specSchema.js';
import { specProjects, taskProjects } from '../spec/specProjects.js';
import { finalVerifySteps, runVerify, verifySteps, type VerifyResult } from '../verify/verify.js';
import type { VerifyLock } from '../verify/verifyLock.js';
import {
  configDeviation,
  invalidConfigResult,
  propagateConfig,
  readWorktreeConfig,
  unknownKeysPropagation,
  type Propagation,
} from './configChange.js';
import { worktreeBuildValidator, type WorktreeConfigValidator } from './selfHosted.js';
import type { RunPhase, RunReporter } from './reporter.js';
import { NO_STOP, type StopRequest } from './stopRequest.js';

export interface RunSpecOptions {
  spec: string;
  /** Ref the spec branch is created from on the first run. */
  base: string;
  /** Run only this task (ignores phases). */
  taskFilter?: string;
  retryBlocked: boolean;
  /** `shared`: the worktree and branch of `run --all` (SRD-31) instead of the spec's own. */
  workspace: 'own' | 'shared';
  /** Model alias for every session instead of the task's `default` / `strong` mapping. */
  modelOverride?: string;
}

export interface RunSpecDeps {
  /** Main checkout; the spec runs in its worktree. */
  repoRoot: string;
  config: Config;
  /** DSD-12: one per run; drives every task session (limits, accounts, retries, HEAD policy). */
  driver: SessionDriver;
  /** Whether the run has one account: words the weekly-limit end. Default: true. */
  singleAccount?: boolean;
  run: ProcessRunner;
  clock: Clock;
  reporter: RunReporter;
  /** Ctrl-C: aborts the current session or wait. */
  signal: AbortSignal;
  /** Finish the running task, start no other; also ends a limit wait. Default: never. */
  stop?: StopRequest;
  version: string;
  /** Defaults: `process.pid` and a `kill(pid, 0)` probe. */
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** SRD-41: a task's config change was committed; later work (the next spec) should use it. */
  onConfigChange?: (config: Config) => void;
  /** SRD-44: validates a task's config edit with the worktree's build. Default: its own build. */
  validateWorktreeConfig?: WorktreeConfigValidator;
  /** CTD-11: one verify at a time on the machine. Default: none, nothing is locked. */
  verifyLock?: VerifyLock;
}

export type RunReason = EventOf<'run.finished'>['reason'];

export interface RunResult {
  exitCode: 0 | 1 | 75 | 130;
  reason: RunReason;
  message?: string;
}

type RunEnd = { reason: RunReason; message?: string };
type SettleResult =
  | { kind: 'committed'; commit: string }
  | { kind: 'blocked'; step: string }
  | { kind: 'fix'; prompt: string };
/** How a red verify with no fix round left is described: after fix rounds, or a re-verify (RBD-4). */
type RedReason = 'fix-rounds' | 're-verify';
/** A task's verify progress across its drive's settles (DS-7 moves it into the session driver). */
type Rounds = { fixRounds: number; verifyRound: number };
type Restore =
  { kind: 'restored'; conflicts: string[] } | { kind: 'conflict'; conflicts: string[] };
type BlockSource = EventOf<'task.blocked'>['source'];

const EXIT_CODES: Readonly<Record<RunReason, RunResult['exitCode']>> = {
  done: 0,
  // Only in logs of runs before SRD-8 dropped phase checkpoints.
  checkpoint: 0,
  'paused-weekly': 75,
  failed: 1,
  interrupted: 130,
  stopped: 0,
};

export { SNAPSHOT_MAX_AGE_MS } from '../limits/policy.js';

const NO_ROUNDS = { fixRounds: 0, verifyRound: 0 } as const;

export function workspacePhase(repoRoot: string, step: WorktreeStep): RunPhase {
  switch (step.step) {
    case 'add':
      return { kind: 'worktree', path: relative(repoRoot, step.path) };
    case 'setup':
      return { kind: 'setup', command: step.command };
    case 'switch':
      return { kind: 'checkout', branch: step.branch };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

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

/**
 * Runs the spec's tasks until it is done (or nothing is runnable), the weekly limit stops it, a
 * stop is requested or it is interrupted. Setup failures (lock, spec, worktree) throw — there is no event log to
 * record them in yet; everything after `run.started` ends in a `run.finished`.
 */
export async function runSpec(options: RunSpecOptions, deps: RunSpecDeps): Promise<RunResult> {
  const { repoRoot, clock, reporter, signal } = deps;
  // SRD-41: `settled` is the committed config; `config` the one in force, which includes the
  // running task's uncommitted change of specrun.config.json until it is committed or blocked.
  let settled = deps.config;
  let config = settled;
  const stop = deps.stop ?? NO_STOP;
  const shared = options.workspace === 'shared';
  const locks = acquireRunLocks(
    {
      repoRoot,
      config,
      ...(deps.pid === undefined ? {} : { pid: deps.pid }),
      ...(deps.isAlive === undefined ? {} : { isAlive: deps.isAlive }),
    },
    { specs: [options.spec], shared },
  );
  try {
    const branch = shared
      ? SHARED_BRANCH
      : specBranch(options.spec, loadSpec(repoRoot, config, options.spec).spec);
    const workspace = {
      repoRoot,
      spec: shared ? SHARED_ID : options.spec,
      branch,
      base: options.base,
      run: deps.run,
      onProgress: (step: WorktreeStep) => reporter.phase(workspacePhase(repoRoot, step)),
    };
    const { path: worktree, copied } = config.worktree
      ? await ensureWorktree({
          ...workspace,
          setup: config.setup,
          copyFiles: config.worktreeFiles,
          ...(shared
            ? {}
            : { committed: [relative(repoRoot, specDir(repoRoot, config, options.spec))] }),
        })
      : await ensureCheckout(workspace);
    if (copied.length > 0) reporter.log('info', `copied into the worktree: ${copied.join(', ')}`);
    // The worktree's copy is what the agent sees and what the log describes.
    const loaded = loadSpec(worktree, config, options.spec);
    const { spec } = loaded;
    const eventsFile = join(loaded.dir, EVENTS_FILE);
    const progressFile = join(loaded.dir, PROGRESS_FILE);
    const logPaths = [relative(worktree, eventsFile), relative(worktree, progressFile)];
    // Outside the worktree: verify logs must never end up in a task commit.
    const logDir = join(repoRoot, '.specrun', 'logs', options.spec);
    const store = createEventStore({
      file: eventsFile,
      runId: randomUUID(),
      clock,
      onWarning: (message) => reporter.log('warn', message),
    });
    const git = createGit(worktree, deps.run);
    const validateWorktreeConfig = deps.validateWorktreeConfig ?? worktreeBuildValidator(deps.run);
    const protocol = loadProtocol();
    const append = (event: NewEvent): SpecrunEvent => {
      const saved = store.append(event);
      reporter.event(saved);
      return saved;
    };
    reporter.plan({ spec, events: store.read().events });

    const currentState = (): SpecState => deriveState(spec, store.read().events);
    const writeProgress = (state: SpecState): void =>
      writeFileSync(progressFile, renderProgress(spec, state));

    /** SRD-24: events and PROGRESS.md only, so uncommitted agent work stays out of it. */
    const commitRunLog = async (): Promise<string | null> => {
      writeProgress(currentState());
      const message = {
        subject: `chore(specrun): ${options.spec} run log`,
        body: '',
        trailers: config.commitTrailers,
      };
      return git.commitPaths(message, logPaths);
    };

    /** SRD-12: recorded only, never enforced. */
    const budgetCheck = (task: SpecTask): void => {
      const totals = currentState().tasks.get(task.id)?.totals;
      if (totals === undefined) return;
      const size = config.sizes[task.size];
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

    const parkedRefOf = (task: string): string => `refs/specrun/parked/${options.spec}/${task}`;

    const commitTask = async (
      task: SpecTask,
      payload: CompleteTaskPayload,
      sessionId: string | null,
    ): Promise<string> => {
      reporter.phase({ kind: 'commit', task: task.id });
      budgetCheck(task);
      writeProgress(previewDone(currentState(), task.id, payload));
      writeIndexes(worktree, config);
      await git.addAll();
      const before = await git.head();
      const commit = await git.commit(
        buildCommitMessage({
          task: task.id,
          sessionId: sessionId ?? 'unknown',
          payload,
          trailers: config.commitTrailers,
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
          trailers: config.commitTrailers,
        },
        [CONFIG_FILE],
      );
      if (commit === null) return;
      const propagation: Propagation = !deps.config.worktree
        ? { status: 'in-place' }
        : (unknownKeysPropagation(ignoredKeys) ??
          (await propagateConfig(createGit(repoRoot, deps.run), commit)));
      settled = config;
      deps.onConfigChange?.(config);
      append({ t: 'config.committed', task: task.id, commit, ...diff, propagation });
      if (propagation.status === 'skipped') {
        reporter.log(
          'warn',
          `${CONFIG_FILE} of ${task.id} not in the main checkout (${propagation.reason}); cherry-pick ${commit.slice(0, 7)} by hand`,
        );
      }
    };

    /** SRD-22: the log is committed first, so parking takes only the agent's work. */
    const blockTask = async (
      task: SpecTask,
      source: BlockSource,
      reason: string,
      kind?: string,
    ): Promise<void> => {
      // A config change is parked with the rest of the work, so it is no longer in force.
      config = settled;
      budgetCheck(task);
      const ref = parkedRefOf(task.id);
      const work = (await git.changedFiles('HEAD')).filter((file) => !logPaths.includes(file));
      append({
        t: 'task.blocked',
        task: task.id,
        reason,
        source,
        ...(kind === undefined ? {} : { kind }),
        ...(work.length === 0 ? {} : { parkedRef: ref }),
      });
      await commitRunLog();
      if (work.length > 0) await git.parkChanges(ref, `specrun: parked ${task.id}\n\n${reason}`);
      reporter.log('warn', `${task.id} blocked (${source}): ${reason}`);
    };

    /** A task that already ran a session stays `interrupted` and resumes next run. */
    const stoppedWhileWaiting = (task: string): RunEnd => ({
      reason: 'stopped',
      message: `stopped while waiting for limits; ${task} continues on the next run`,
    });

    const pausedWeekly: RunEnd = {
      reason: 'paused-weekly',
      message:
        (deps.singleAccount ?? true)
          ? 'weekly usage left below the minimum'
          : 'weekly usage left below the minimum on every account',
    };

    /**
     * SRD-41/42/6: config check, staged verify, then commit, fix round or block. Needs only what
     * the log provides, so it runs without a session, too (re-verify of a restored task).
     * `onPayload` sees the payload (with a config deviation added) before verify starts; the
     * caller appends `task.completed` there, this stage never does.
     */
    const settleCompleted = async (
      task: SpecTask,
      input: {
        payload: CompleteTaskPayload;
        sessionId: string | null;
        verifyRound: number;
        fixRoundsLeft: number;
        redReason: RedReason;
        onPayload?: (payload: CompleteTaskPayload) => void;
      },
    ): Promise<SettleResult> => {
      const { sessionId, fixRoundsLeft, redReason, onPayload } = input;
      const reportedPayload = input.payload;
      // SRD-41: before verify, so a task that changes the verify steps is checked by them.
      const change = await readWorktreeConfig(worktree, git, settled, validateWorktreeConfig);
      config = change.kind === 'changed' ? change.config : settled;
      const deviation = change.kind === 'changed' ? configDeviation(change.diff) : null;
      const reported = reportedPayload;
      const payload =
        deviation === null
          ? reported
          : { ...reported, deviations: [...reported.deviations, deviation] };
      onPayload?.(payload);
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
      // RBD-22: rounds continue over every earlier verify of the task, so no log is overwritten.
      const round = currentState().tasks.get(task.id)?.nextVerifyRound ?? 0;
      // SRD-42: the index holds the task's work while the steps run, so a step can tell
      // its own changes (e.g. a regenerated file) from the agent's with `git diff`.
      // IXD-11: the index is written first, so a check step never sees a stale one.
      writeIndexes(worktree, config);
      await git.addAll();
      const tree = await git.writeTree();
      const logFile = join(logDir, `${task.id}-verify-${round}-${tree.slice(0, 7)}.log`);
      let verify: VerifyResult;
      if (change.kind === 'invalid') {
        try {
          verify = await invalidConfigResult(change.problems, logFile);
        } finally {
          await git.resetIndex();
        }
      } else {
        // A new setup command (e.g. a first install) runs in the worktree before the checks.
        const setup =
          change.kind === 'changed' && change.diff.setupChanged && deps.config.worktree
            ? config.setup
            : null;
        const steps = [
          ...(setup === null ? [] : [{ name: 'setup', command: setup }]),
          // MRD-7: the task's projects for its steps, the spec's for the checks of its result.
          ...verifySteps(config, {
            task: taskProjects(spec, task, config),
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
        try {
          verify = await runVerify({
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
                      signal,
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
        } finally {
          // A fix session reads `git diff` for its whole work, not only what came after.
          await git.resetIndex();
        }
      }
      append({
        t: 'verify.finished',
        task: task.id,
        round,
        ok: verify.ok,
        durationMs: verify.durationMs,
        steps: verify.steps,
        log: logFile,
        tree,
      });
      if (verify.ok) {
        if (change.kind === 'changed') await commitConfig(task, change.diff, change.ignoredKeys);
        return { kind: 'committed', commit: await commitTask(task, payload, sessionId) };
      }
      const fixRounds = config.verifyFixRounds - fixRoundsLeft;
      if (fixRoundsLeft > 0) {
        return {
          kind: 'fix',
          prompt: verifyFailedPrompt(verify.summary, fixRounds + 1, config.verifyFixRounds),
        };
      }
      const failed = verify.steps.find((step) => !step.ok)?.name ?? 'verify';
      const why = redReason === 're-verify' ? 'on re-verify' : `after ${fixRounds} fix round(s)`;
      await blockTask(
        task,
        'verify',
        `verify step "${failed}" still failing ${why}; log: ${logFile}`,
      );
      return { kind: 'blocked', step: failed };
    };

    /** DSD-12: the task's session segments from `entry` on; null when it ended in a commit or a block. */
    const driveTask = async (
      task: SpecTask,
      entry: SessionEntry,
      rounds: Rounds = NO_ROUNDS,
    ): Promise<RunEnd | null> => {
      let { fixRounds, verifyRound } = rounds;
      const result = await deps.driver.drive({
        scope: {
          kind: 'task',
          spec: options.spec,
          task: task.id,
          briefPath: loaded.briefPath(task.id),
        },
        cwd: worktree,
        model: options.modelOverride ?? config.models[task.model],
        config: () => config,
        prompt: () =>
          buildPrompt({
            spec: loaded,
            task,
            state: currentState(),
            protocol,
            workspace: { config, repoRoot: worktree },
          }),
        compactAt: config.sizes[task.size].compactAt ?? null,
        entry,
        base: currentState().tasks.get(task.id)?.totals ?? { turns: 0, costUsd: 0 },
        log: append,
        verifyCommands: finalVerifySteps(config, specProjects(spec)).map((step) => step.command),
        settle: async (payload, { sessionId }) => {
          const outcome = await settleCompleted(task, {
            payload,
            sessionId,
            verifyRound,
            fixRoundsLeft: config.verifyFixRounds - fixRounds,
            redReason: 'fix-rounds',
            onPayload: (reported) =>
              append({ t: 'task.completed', task: task.id, sessionId, payload: reported }),
          });
          verifyRound += 1;
          if (outcome.kind !== 'fix') return { kind: 'done', value: null };
          fixRounds += 1;
          return { kind: 'continue', reason: 'verify-fix', prompt: outcome.prompt };
        },
      });
      switch (result.kind) {
        case 'settled':
          return null;
        case 'failed': {
          const { source, reason, kind } = result.cause;
          await blockTask(task, source, reason, kind);
          return null;
        }
        case 'weekly':
          return pausedWeekly;
        case 'stopped':
          return stoppedWhileWaiting(task.id);
        case 'interrupted':
          return { reason: 'interrupted' };
      }
    };

    /**
     * RBD-6 / RBD-7: applies the parked work onto HEAD. The tree must be clean, so the log is
     * committed first. `task.restored` only once the work is in the tree; a restore that keeps
     * its conflicts continues in a session, whatever `mode` asked for.
     */
    const restoreWork = async (
      task: SpecTask,
      ref: string,
      mode: 'verify' | 'session',
      onConflict: 'abort' | 'keep',
    ): Promise<Restore> => {
      await commitRunLog();
      const { ok, conflicts } = await git.restoreParked(ref, onConflict);
      if (!ok) return { kind: 'conflict', conflicts };
      append({
        t: 'task.restored',
        task: task.id,
        parkedRef: ref,
        mode: conflicts.length > 0 ? 'session' : mode,
        conflicts,
      });
      return { kind: 'restored', conflicts };
    };

    /** RBD-6: a plain run leaves conflicting parked work where it is and blocks again. */
    const blockOnConflict = (
      task: SpecTask,
      block: TaskBlock,
      ref: string,
      conflicts: readonly string[],
    ): void => {
      append({
        t: 'task.blocked',
        task: task.id,
        reason: `parked work conflicts with HEAD (${conflicts.join(', ')})`,
        // Only verify-blocked tasks restore in a plain run; `manual` is not an event source.
        source: block.source === 'manual' ? 'verify' : block.source,
        ...(block.kind === null ? {} : { kind: block.kind }),
        parkedRef: ref,
      });
      reporter.log(
        'warn',
        `✗ ${task.id} parked work conflicts with HEAD (${conflicts.join(', ')}); stays blocked — resolve by hand, --retry-blocked, or set todo --discard-work`,
      );
    };

    /** RBD-5: `--retry-blocked` on a task blocked for anything but a re-verifiable verify. */
    const retryTask = async (
      task: SpecTask,
      current: TaskState,
      block: TaskBlock,
    ): Promise<RunEnd | null> => {
      let conflicts: string[] = [];
      if (current.parkedRef !== null) {
        reporter.log('info', `↻ ${task.id} restoring parked work (${block.source}) → session`);
        ({ conflicts } = await restoreWork(task, current.parkedRef, 'session', 'keep'));
      }
      const next = {
        reason: 'block-retry' as const,
        prompt: blockRetryPrompt(block, conflicts, current.parkedRef !== null),
      };
      return driveTask(task, resumeEntry(current, 'continue', next));
    };

    /** RBD-3 / RBD-4 / RBD-8: the verify stage on the recorded completion, with no agent. */
    const reverifyTask = async (
      task: SpecTask,
      current: TaskState,
      completed: NonNullable<TaskState['completed']>,
    ): Promise<RunEnd | null> => {
      const block = current.status === 'blocked' ? current.block : null;
      const plain = block !== null && !options.retryBlocked;
      if (block !== null && current.parkedRef !== null) {
        reporter.log('info', `↻ ${task.id} restoring parked work (${block.source}) → verify`);
        const ref = current.parkedRef;
        const restored = await restoreWork(task, ref, 'verify', plain ? 'abort' : 'keep');
        if (restored.kind === 'conflict') {
          blockOnConflict(task, block, ref, restored.conflicts);
          return null;
        }
        // RBD-6: the conflicts come first, so the session resolves them instead of a re-verify.
        if (restored.conflicts.length > 0) {
          const prompt = blockRetryPrompt(block, restored.conflicts, true);
          const next = { reason: 'block-retry' as const, prompt };
          return driveTask(task, resumeEntry(current, 'continue', next));
        }
      } else {
        reporter.log('info', `↻ ${task.id} interrupted after complete_task → verify`);
      }
      const outcome = await settleCompleted(task, {
        payload: completed.payload,
        sessionId: completed.sessionId,
        verifyRound: 0,
        // A fresh budget: the earlier rounds were spent on what made the task block.
        fixRoundsLeft: plain ? 0 : config.verifyFixRounds,
        redReason: plain ? 're-verify' : 'fix-rounds',
      });
      switch (outcome.kind) {
        case 'committed':
          reporter.log(
            'info',
            `✓ ${task.id} verify green → committed ${outcome.commit.slice(0, 7)}`,
          );
          return null;
        case 'blocked':
          if (plain) {
            reporter.log('warn', `✗ ${task.id} verify still red (${outcome.step}); parked again`);
            reporter.log(
              'warn',
              `fix the environment and run again, or --retry-blocked to let the agent fix it (verify runs in ${worktree} on ${branch})`,
            );
          }
          return null;
        case 'fix': {
          const next = { reason: 'verify-fix' as const, prompt: outcome.prompt };
          const rounds = { fixRounds: 1, verifyRound: 1 };
          return driveTask(task, resumeEntry(current, 'continue', next), rounds);
        }
      }
    };

    /** One task, dispatched on its next action (RBD-2); null when it ended in a commit or a block. */
    const runTask = async (task: SpecTask, state: SpecState): Promise<RunEnd | null> => {
      const current = state.tasks.get(task.id);
      if (current === undefined) throw new Error(`unknown task ${task.id}`);
      const action = nextAction(current, options);
      if (action === 're-verify' && current.completed !== null) {
        return reverifyTask(task, current, current.completed);
      }
      if (action === 'retry' && current.block !== null) {
        return retryTask(task, current, current.block);
      }
      const crashed = current.status === 'interrupted';
      // RBD-17: after a lone restore the reducer already points at the task's latest session.
      const conflicts = crashed ? current.pendingConflicts : [];
      const next = { reason: 'crash-resume' as const, prompt: crashResumePrompt(conflicts) };
      return driveTask(task, resumeEntry(current, crashed ? 'resume' : 'start', next));
    };

    const notRunnable = (state: SpecState, id: string): string => {
      const task = spec.tasks.find((t) => t.id === id);
      if (task === undefined) return `Task ${id} is not in the spec`;
      const current = state.tasks.get(id);
      const status = current?.status ?? 'todo';
      const waiting = task.needs.filter((need) => state.tasks.get(need)?.status !== 'done');
      const detail = waiting.length > 0 ? `, waits for ${waiting.join(', ')}` : '';
      const action = current === undefined ? null : nextAction(current, options);
      const hint = action === 'wait-retry' ? ' (use --retry-blocked)' : '';
      return `Task ${id} is not runnable: ${status}${detail}${hint}`;
    };

    const loop = async (): Promise<RunEnd> => {
      // A task blocked in this run is not retried by `retryBlocked` in the same run.
      const attempted = new Set<string>();
      for (;;) {
        if (signal.aborted) return { reason: 'interrupted' };
        if (stop.requested) return { reason: 'stopped' };
        const state = currentState();
        const runnable = runnableTasks(spec, state, options).filter((t) => !attempted.has(t.id));
        // Blocked tasks close their phase, but a re-verify or retry of one is still work.
        const wanted = runnable.filter(
          (t) => options.taskFilter === undefined || t.id === options.taskFilter,
        );
        if (lowestOpenPhase(spec, state) === null && wanted.length === 0) return { reason: 'done' };
        let task: SpecTask | undefined;
        if (options.taskFilter !== undefined) {
          if (attempted.has(options.taskFilter)) return { reason: 'done' };
          task = runnable.find((t) => t.id === options.taskFilter);
          if (task === undefined) {
            return { reason: 'failed', message: notRunnable(state, options.taskFilter) };
          }
        } else {
          // SRD-8: phases only order the work — a later phase runs when nothing earlier can.
          task = runnable.reduce<SpecTask | undefined>(
            (lowest, t) => (lowest === undefined || t.phase < lowest.phase ? t : lowest),
            undefined,
          );
          if (task === undefined) {
            const waiting = spec.tasks
              .filter((t) => state.tasks.get(t.id)?.status === 'todo')
              .map((t) => t.id);
            return {
              reason: 'done',
              message: `nothing runnable: ${waiting.join(', ')} wait for blocked tasks`,
            };
          }
        }
        attempted.add(task.id);
        const end = await runTask(task, state);
        if (end !== null) return end;
      }
    };

    append({
      t: 'run.started',
      spec: options.spec,
      branch,
      base: options.base,
      version: deps.version,
      options: {
        retryBlocked: options.retryBlocked,
        ...(shared ? { workspace: 'shared' } : {}),
        ...(options.taskFilter === undefined ? {} : { taskFilter: options.taskFilter }),
        ...(options.modelOverride === undefined ? {} : { modelOverride: options.modelOverride }),
      },
    });
    let end: RunEnd;
    try {
      end = await loop();
    } catch (error) {
      end =
        isAbort(error) || signal.aborted
          ? { reason: 'interrupted' }
          : { reason: 'failed', message: errorMessage(error) };
      if (end.reason === 'failed') reporter.log('error', errorMessage(error));
    }
    try {
      append({
        t: 'run.finished',
        reason: end.reason,
        ...(end.message === undefined ? {} : { message: end.message }),
      });
      await commitRunLog();
    } catch (error) {
      reporter.log('error', `could not record the end of the run: ${errorMessage(error)}`);
    }
    return {
      exitCode: EXIT_CODES[end.reason],
      reason: end.reason,
      ...(end.message === undefined ? {} : { message: end.message }),
    };
  } finally {
    locks.release();
  }
}
