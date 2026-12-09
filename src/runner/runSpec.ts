import { randomUUID } from 'node:crypto';
import { join, relative } from 'node:path';
import type { Config } from '../config/configSchema.js';
import type { EventOf, NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { EVENTS_FILE, createEventStore } from '../events/eventStore.js';
import {
  deriveState,
  lowestOpenPhase,
  nextAction,
  resumeEntry,
  runnableTasks,
  type SessionEntry,
  type SpecState,
  type TaskBlock,
  type TaskState,
} from '../events/taskState.js';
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
import { PROGRESS_FILE } from '../progress/renderProgress.js';
import { buildPrompt, loadProtocol } from '../session/buildPrompt.js';
import { blockRetryPrompt, crashResumePrompt } from '../session/followUps.js';
import type { SessionDriver } from '../session/sessionDriver.js';
import { loadSpec, specDir } from '../spec/loadSpec.js';
import type { SpecTask } from '../spec/specSchema.js';
import { specProjects } from '../spec/specProjects.js';
import { finalVerifySteps } from '../verify/verify.js';
import type { VerifyLock } from '../verify/verifyLock.js';
import { worktreeBuildValidator, type WorktreeConfigValidator } from './selfHosted.js';
import type { RunPhase, RunReporter } from './reporter.js';
import { createTaskWork } from './taskWork.js';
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

/**
 * Runs the spec's tasks until it is done (or nothing is runnable), the weekly limit stops it, a
 * stop is requested or it is interrupted. Setup failures (lock, spec, worktree) throw — there is no event log to
 * record them in yet; everything after `run.started` ends in a `run.finished`.
 */
export async function runSpec(options: RunSpecOptions, deps: RunSpecDeps): Promise<RunResult> {
  const { repoRoot, clock, reporter, signal, config } = deps;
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
    const store = createEventStore({
      file: eventsFile,
      runId: randomUUID(),
      clock,
      onWarning: (message) => reporter.log('warn', message),
    });
    const protocol = loadProtocol();
    const append = (event: NewEvent): SpecrunEvent => {
      const saved = store.append(event);
      reporter.event(saved);
      return saved;
    };
    reporter.plan({ spec, events: store.read().events });

    const currentState = (): SpecState => deriveState(spec, store.read().events);
    const work = createTaskWork({
      worktree,
      repoRoot,
      spec: loaded,
      config,
      git: createGit(worktree, deps.run),
      run: deps.run,
      append,
      currentState,
      reporter,
      signal,
      ...(deps.verifyLock === undefined ? {} : { verifyLock: deps.verifyLock }),
      validateWorktreeConfig: deps.validateWorktreeConfig ?? worktreeBuildValidator(deps.run),
      ...(deps.onConfigChange === undefined ? {} : { onConfigChange: deps.onConfigChange }),
      logPaths: [relative(worktree, eventsFile), relative(worktree, progressFile)],
      // Outside the worktree: verify logs must never end up in a task commit.
      logDir: join(repoRoot, '.specrun', 'logs', options.spec),
      worktrees: config.worktree,
    });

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

    /** DSD-12: the task's session segments from `entry` on; null when it ended in a commit or a block. */
    const driveTask = async (task: SpecTask, entry: SessionEntry): Promise<RunEnd | null> => {
      // Read once per drive; `config` is read per segment (DS-4).
      const config = work.config();
      const result = await deps.driver.drive({
        scope: {
          kind: 'task',
          spec: options.spec,
          task: task.id,
          briefPath: loaded.briefPath(task.id),
        },
        cwd: worktree,
        model: options.modelOverride ?? config.models[task.model],
        config: () => work.config(),
        prompt: () =>
          buildPrompt({
            spec: loaded,
            task,
            state: currentState(),
            protocol,
            workspace: { config: work.config(), repoRoot: worktree },
          }),
        compactAt: config.sizes[task.size].compactAt ?? null,
        entry,
        base: currentState().tasks.get(task.id)?.totals ?? { turns: 0, costUsd: 0 },
        log: append,
        verifyCommands: finalVerifySteps(config, specProjects(spec)).map((step) => step.command),
        settle: async (payload, { sessionId }) => {
          const outcome = await work.settle(task, { payload, sessionId }, 'session');
          return outcome.kind === 'fix'
            ? { kind: 'continue', reason: 'verify-fix', prompt: outcome.prompt }
            : { kind: 'done', value: null };
        },
      });
      switch (result.kind) {
        case 'settled':
          return null;
        case 'failed':
          await work.block(task, result.cause);
          return null;
        case 'weekly':
          return pausedWeekly;
        case 'stopped':
          return stoppedWhileWaiting(task.id);
        case 'interrupted':
          return { reason: 'interrupted' };
      }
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
        ({ conflicts } = await work.restore(task, current.parkedRef, 'session', 'keep'));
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
        const restored = await work.restore(task, ref, 'verify', plain ? 'abort' : 'keep');
        if (restored.kind === 'conflict') {
          work.blockOnConflict(task, block, ref, restored.conflicts);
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
      const outcome = await work.settle(task, completed, plain ? 're-verify' : 'verify');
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
          return driveTask(task, resumeEntry(current, 'continue', next));
        }
      }
    };

    /** One task, dispatched on its next action (RBD-2); null when it ended in a commit or a block. */
    const runTask = async (task: SpecTask, state: SpecState): Promise<RunEnd | null> => {
      const current = state.tasks.get(task.id);
      if (current === undefined) throw new Error(`unknown task ${task.id}`);
      work.begin(task.id);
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
      await work.commitRunLog();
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
