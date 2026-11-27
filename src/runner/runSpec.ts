import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { z } from 'zod';
import type { PreparedAccount } from '../accounts/prepare.js';
import { describeDiff, type ConfigDiff } from '../config/configDiff.js';
import type { Config } from '../config/configSchema.js';
import { CONFIG_FILE } from '../config/loadConfig.js';
import type {
  CompleteTaskPayload,
  EventOf,
  NewEvent,
  SESSION_REASONS,
  SpecrunEvent,
} from '../events/eventSchema.js';
import { EVENTS_FILE, createEventStore } from '../events/eventStore.js';
import {
  deriveState,
  isLastOpenTask,
  lowestOpenPhase,
  nextAction,
  runnableTasks,
  type SpecState,
  type TaskBlock,
  type TaskState,
} from '../events/taskState.js';
import { buildCommitMessage } from '../git/commitMessage.js';
import { recordAnalytics } from '../analytics/recordAnalytics.js';
import { createGit } from '../git/git.js';
import { SHARED_BRANCH, SHARED_ID } from '../git/workspace.js';
import { ensureCheckout, ensureWorktree, type WorktreeStep } from '../git/worktree.js';
import { isTransientError, TRANSIENT_WAITS_MS } from '../session/transientError.js';
import { waitUntil, type Clock } from '../limits/clock.js';
import {
  chooseAccount,
  limitHitTarget,
  needsProbe,
  switchReason,
  waitTarget,
  type AccountChoice,
  type AccountUsage,
} from '../limits/policy.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { NO_USAGE_STORE, type UsageStore } from '../limits/usageStore.js';
import type { ProcessRunner } from '../process/run.js';
import { PROGRESS_FILE, renderProgress } from '../progress/renderProgress.js';
import type { AgentSession, CumulativeTotals, SessionObserver } from '../session/agentSession.js';
import {
  buildPrompt,
  loadProtocol,
  PART_SEPARATOR,
  type PromptParts,
} from '../session/buildPrompt.js';
import {
  blockRetryPrompt,
  crashResumePrompt,
  limitResumePrompt,
  errorRetryPrompt,
  noCallNudgePrompt,
  verifyFailedPrompt,
} from '../session/followUps.js';
import { writeIndexes } from '../index/syncIndex.js';
import { loadSpec, specDir } from '../spec/loadSpec.js';
import type { SpecTask } from '../spec/specSchema.js';
import { specProjects, taskProjects } from '../spec/specProjects.js';
import { finalVerifySteps, runVerify, verifySteps, type VerifyResult } from '../verify/verify.js';
import {
  configDeviation,
  invalidConfigResult,
  propagateConfig,
  readWorktreeConfig,
  unknownKeysPropagation,
  type Propagation,
} from './configChange.js';
import { worktreeBuildValidator, type WorktreeConfigValidator } from './selfHosted.js';
import { acquireLock, isProcessAlive, lockFile, type Lock } from './lock.js';
import type { RunPhase, RunReporter, WaitingUpdate } from './reporter.js';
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
  /** MAD-7 / MAD-10: move past an account that only has to wait. Default: false. */
  burn?: boolean;
}

/** An account the run may use, with its own usage probe. */
export type RunAccount = PreparedAccount & { probe: () => Promise<UsageSnapshot | null> };

export interface RunSpecDeps {
  /** Main checkout; the spec runs in its worktree. */
  repoRoot: string;
  config: Config;
  session: AgentSession;
  run: ProcessRunner;
  clock: Clock;
  /** In priority order (MAD-4); one implicit `default` account without a global config. */
  accounts: readonly [RunAccount, ...RunAccount[]];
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
  /** Usage known from other commands, and where this run's readings go. Default: none. */
  usageStore?: UsageStore;
}

export type RunReason = EventOf<'run.finished'>['reason'];

export interface RunResult {
  exitCode: 0 | 1 | 75 | 130;
  reason: RunReason;
  message?: string;
}

type SessionReason = (typeof SESSION_REASONS)[number];
type RunEnd = { reason: RunReason; message?: string };
type SettleResult =
  | { kind: 'committed'; commit: string }
  | { kind: 'blocked'; step: string }
  | { kind: 'fix'; prompt: string };
/** How a red verify with no fix round left is described: after fix rounds, or a re-verify (RBD-4). */
type RedReason = 'fix-rounds' | 're-verify';
type NextSegment = { reason: SessionReason; prompt: string };
/** Where the session loop of a task starts. */
interface SessionEntry {
  sessionId: string | null;
  segment: number;
  previous: CumulativeTotals | null;
  next: NextSegment;
  attempt: number;
  fixRounds: number;
  verifyRound: number;
}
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

// Follow-up prompts carry none of the initial parts.
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };

const ToolInputSchema = z
  .object({
    file_path: z.string(),
    path: z.string(),
    command: z.string(),
    pattern: z.string(),
    description: z.string(),
  })
  .partial();

/** RBD-22: the verify round after the highest recorded one of the task; 0 for its first verify. */
function nextVerifyRound(events: readonly SpecrunEvent[], task: string): number {
  let highest = -1;
  for (const event of events) {
    if (event.t === 'verify.finished' && event.task === task)
      highest = Math.max(highest, event.round);
  }
  return highest + 1;
}

function toolDetail(input: unknown): string {
  const parsed = ToolInputSchema.safeParse(input);
  if (!parsed.success) return '';
  const { file_path, path, command, pattern, description } = parsed.data;
  const detail = file_path ?? path ?? command ?? pattern ?? description ?? '';
  return detail.split('\n')[0] ?? '';
}

/** Every spec run in place shares the main checkout, so only one of them may run at a time. */
export const CHECKOUT_LOCK = '.checkout';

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

function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function snapshotEvent(snapshot: UsageSnapshot, account: string): NewEvent {
  return {
    t: 'usage.snapshot',
    account,
    sessionLeft: snapshot.session?.leftPercent ?? null,
    sessionResetsAt: snapshot.session?.resetsAt?.toISOString() ?? null,
    weeklyLeft: snapshot.weekly?.leftPercent ?? null,
    weeklyResetsAt: snapshot.weekly?.resetsAt?.toISOString() ?? null,
    source: snapshot.source,
  };
}

/** Totals a crashed session reached, summed from its recorded segments (the SDK's are cumulative). */
function cumulativeOf(state: SpecState, task: string, sessionId: string): CumulativeTotals | null {
  const segments = state.sessions.filter((s) => s.task === task && s.sessionId === sessionId);
  if (segments.length === 0) return null;
  return segments.reduce<CumulativeTotals>(
    (sum, s) => ({
      turns: sum.turns + s.turns,
      inputTokens: sum.inputTokens + s.inputTokens,
      outputTokens: sum.outputTokens + s.outputTokens,
      cacheRead: sum.cacheRead + s.cacheRead,
      cacheWrite: sum.cacheWrite + s.cacheWrite,
      costUsd: sum.costUsd + s.costUsd,
    }),
    { turns: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
  );
}

/** Segment number after the latest recorded segment of `sessionId`; 0 when none is recorded. */
function nextSegmentOf(state: SpecState, task: string, sessionId: string): number {
  const segments = state.sessions.filter((s) => s.task === task && s.sessionId === sessionId);
  return segments.reduce((next, s) => Math.max(next, s.segment + 1), 0);
}

/**
 * RBD-17: files a restore left in conflict when no session has started on the task since — the
 * resumed session has to resolve them first. Empty otherwise.
 */
function pendingConflicts(events: readonly SpecrunEvent[], task: string): string[] {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event === undefined || !('task' in event) || event.task !== task) continue;
    if (event.t === 'task.restored') return event.conflicts;
    if (event.t === 'session.started') return [];
  }
  return [];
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
  const take = (name: string): Lock =>
    acquireLock(lockFile(repoRoot, name), deps.pid ?? process.pid, deps.isAlive ?? isProcessAlive);
  const shared = options.workspace === 'shared';
  const locks = [take(options.spec)];
  try {
    // One worktree, so one run in it at a time.
    if (shared) locks.push(take(SHARED_ID));
    if (!config.worktree) locks.push(take(CHECKOUT_LOCK));
    const branch = shared
      ? SHARED_BRANCH
      : (loadSpec(repoRoot, config, options.spec).spec.branch ?? `specrun/${options.spec}`);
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
    const accounts = deps.accounts;
    const burn = options.burn ?? false;
    const single = accounts.length === 1;
    const usageStore = deps.usageStore ?? NO_USAGE_STORE;
    const snapshots = new Map<string, UsageSnapshot>();
    const blockedUntil = new Map<string, Date>();
    // Starts from what other commands learnt: a weekly-low account isn't probed again before
    // its reset, an account blocked by another run is waited for instead of hit again.
    // Logged when first used, so the log and the dashboard show what the decision was based on.
    const unlogged = new Set<string>();
    for (const [name, stored] of usageStore.read()) {
      if (stored.snapshot !== null) {
        snapshots.set(name, stored.snapshot);
        unlogged.add(name);
      }
      if (stored.blockedUntil !== null) blockedUntil.set(name, stored.blockedUntil);
    }
    // Warn once per failure streak: a dead probe would otherwise warn before every segment.
    const probeFailing = new Set<string>();
    // The run starts on the priority account: leaving it at once is a switch too (MAD-12).
    let lastAccount: string = accounts[0].name;
    reporter.plan({ spec, events: store.read().events });

    const append = (event: NewEvent): SpecrunEvent => {
      const saved = store.append(event);
      reporter.event(saved);
      return saved;
    };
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

    const wait = async (
      task: string,
      account: string,
      reason: WaitingUpdate['reason'],
      until: Date,
    ): Promise<'waited' | 'stopped'> => {
      // Nothing runs while waiting, so a stop request ends the wait instead of outlasting it.
      if (stop.requested) return 'stopped';
      append({ t: 'limit.wait', task, account, reason, until: until.toISOString() });
      reporter.waiting({ until, reason, account });
      const waitAbort = new AbortController();
      const forward = (): void => waitAbort.abort();
      signal.addEventListener('abort', forward, { once: true });
      const unsubscribe = stop.onRequest(forward);
      // Either may have happened before the listeners were added (e.g. during `reporter.waiting`).
      if (signal.aborted || stop.requested) forward();
      try {
        await waitUntil(until, {
          clock,
          signal: waitAbort.signal,
          onTick: () => reporter.waiting({ until, reason, account }),
        });
        return 'waited';
      } catch (error) {
        if (signal.aborted || !stop.requested) throw error;
        return 'stopped';
      } finally {
        signal.removeEventListener('abort', forward);
        unsubscribe();
      }
    };

    const usageOf = (account: RunAccount): AccountUsage => ({
      name: account.name,
      limits: account.limits,
      snapshot: snapshots.get(account.name) ?? null,
      blockedUntil: blockedUntil.get(account.name) ?? null,
    });
    const accountNamed = (name: string): RunAccount => {
      const found = accounts.find((account) => account.name === name);
      if (found === undefined) throw new Error(`unknown account ${name}`);
      return found;
    };
    const choose = (current: string | null): AccountChoice =>
      chooseAccount(accounts.map(usageOf), { burn, current }, clock.now());

    const refreshUsage = async (account: RunAccount): Promise<void> => {
      const known = snapshots.get(account.name) ?? null;
      if (known !== null && !needsProbe(known, account.limits, clock.now())) {
        if (unlogged.delete(account.name)) append(snapshotEvent(known, account.name));
        return;
      }
      unlogged.delete(account.name);
      reporter.phase({ kind: 'usage' });
      const probed = await account.probe();
      if (probed !== null) {
        snapshots.set(account.name, probed);
        usageStore.recordSnapshot(account.name, probed);
        probeFailing.delete(account.name);
        append(snapshotEvent(probed, account.name));
      } else if (!probeFailing.has(account.name)) {
        probeFailing.add(account.name);
        const which = single ? '' : ` for ${account.name}`;
        reporter.log('warn', `usage probe failed${which} — running without limit data`);
      }
    };

    /** The waited-for account starts over: fresh usage, no block. */
    const waitFor = async (
      task: string,
      choice: Extract<AccountChoice, { action: 'wait' }>,
    ): Promise<'waited' | 'stopped'> => {
      const waited = await wait(task, choice.account, choice.reason, choice.until);
      if (waited === 'waited') {
        snapshots.delete(choice.account);
        blockedUntil.delete(choice.account);
      }
      return waited;
    };

    /**
     * SRD-10 / MAD-9: before each segment. Picks the account (`current` stays while it can go),
     * waits when none can go; 'stop' when every account is weekly-low.
     */
    const pauseCheck = async (
      task: string,
      current: string | null,
    ): Promise<RunAccount | 'stop' | 'stopped'> => {
      for (;;) {
        for (const account of accounts) await refreshUsage(account);
        const choice = choose(current);
        if (choice.action === 'go') return accountNamed(choice.account);
        if (choice.action === 'stop') return 'stop';
        if ((await waitFor(task, choice)) === 'stopped') return 'stopped';
      }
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

    /** SRD-6: the runner owns git — an agent commit is undone, its changes kept. */
    const checkHead = async (task: string, before: string): Promise<void> => {
      const after = await git.head();
      if (after === before) return;
      await git.resetSoft(before);
      append({
        t: 'protocol.violation',
        task,
        kind: 'agent-commit',
        detail: `HEAD moved ${before.slice(0, 7)} → ${after.slice(0, 7)}; soft-reset, changes kept`,
      });
    };

    /** A task that already ran a session stays `interrupted` and resumes next run. */
    const stoppedWhileWaiting = (task: string): RunEnd => ({
      reason: 'stopped',
      message: `stopped while waiting for limits; ${task} continues on the next run`,
    });

    const pausedWeekly: RunEnd = {
      reason: 'paused-weekly',
      message: single
        ? 'weekly usage left below the minimum'
        : 'weekly usage left below the minimum on every account',
    };

    /** MAD-12: recorded whenever a segment runs on another account than the one before. */
    const switchTo = (task: string, account: RunAccount): void => {
      if (account.name !== lastAccount) {
        const from = accountNamed(lastAccount);
        append({
          t: 'account.switched',
          task,
          from: from.name,
          to: account.name,
          reason: switchReason(usageOf(from), clock.now()),
        });
      }
      lastAccount = account.name;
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
      const round = nextVerifyRound(store.read().events, task.id);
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
        reporter.phase({
          kind: 'verify',
          task: task.id,
          round,
          steps: steps.map((step) => step.name),
        });
        try {
          verify = await runVerify({
            steps,
            cwd: worktree,
            logFile,
            run: deps.run,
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

    /** The session segments of a task from `entry` on; null when it ended in a commit or a block. */
    const runSessions = async (task: SpecTask, entry: SessionEntry): Promise<RunEnd | null> => {
      const model = options.modelOverride ?? config.models[task.model];
      const { attempt } = entry;
      let { sessionId, segment, previous, next, fixRounds, verifyRound } = entry;
      // MAD-9: chosen in priority order at task start, then sticky.
      let taskAccount: string | null = null;
      let errorRetries = 0;

      for (;;) {
        const pause = await pauseCheck(task.id, taskAccount);
        if (pause === 'stop') return pausedWeekly;
        if (pause === 'stopped') return stoppedWhileWaiting(task.id);
        const account = pause;
        switchTo(task.id, account);
        taskAccount = account.name;
        const current = currentState();
        let reason = next.reason;
        let prompt = next.prompt;
        let parts = NO_PARTS;
        // No session to resume (first segment, or the SDK never reported an id): start fresh.
        if (sessionId === null) {
          const built = buildPrompt({
            spec: loaded,
            task,
            state: current,
            protocol,
            workspace: { config, repoRoot: worktree },
          });
          // RBD-5: a retry without a session to continue gets the retry text after the brief.
          const retry = reason === 'block-retry';
          reason = retry ? 'block-retry' : 'start';
          prompt = retry ? `${built.text.trimEnd()}${PART_SEPARATOR}${prompt}\n` : built.text;
          parts = built.parts;
          segment = 0;
          previous = null;
        }
        reporter.phase({ kind: 'agent', task: task.id });
        append({
          t: 'session.started',
          task: task.id,
          account: account.name,
          sessionId,
          segment,
          attempt,
          model,
          reason,
          prompt: parts,
        });

        const base = current.tasks.get(task.id)?.totals ?? { turns: 0, costUsd: 0 };
        const seen: { snapshot: UsageSnapshot | null; turns: number } = {
          snapshot: null,
          turns: 0,
        };
        const observer: SessionObserver = {
          onToolUse: (tool, input) =>
            reporter.activity({ task: task.id, tool, detail: toolDetail(input) }),
          onUsage: (snapshot) => (seen.snapshot = snapshot),
          onTurn: (turn) => {
            seen.turns += 1;
            reporter.turn({
              task: task.id,
              turns: base.turns + seen.turns,
              context: turn.context,
              costUsd: base.costUsd,
            });
          },
        };
        const head = await git.head();
        const thisSegment = segment;
        const transcriptFile = (id: string): string =>
          join(
            config.transcriptsDir,
            basename(repoRoot),
            options.spec,
            task.id,
            `${id}-${thisSegment}.jsonl.gz`,
          );
        const result = await deps.session.run(
          {
            prompt,
            cwd: worktree,
            model,
            maxTurns: config.maxTurns,
            resumeSessionId: sessionId,
            previous,
            transcriptFile,
            // RBD-18: logged at once, so a hard crash mid-session can still resume it.
            onSessionId: (id) =>
              append({
                t: 'session.identified',
                task: task.id,
                sessionId: id,
                segment: thisSegment,
              }),
            signal,
            env: account.env,
          },
          observer,
        );
        append({
          t: 'session.finished',
          task: task.id,
          account: account.name,
          sessionId: result.sessionId ?? sessionId,
          segment,
          outcome: result.outcome,
          ...(result.error === null ? {} : { error: result.error }),
          ...result.stats,
        });
        const finishedId = result.sessionId ?? sessionId;
        if (finishedId !== null) {
          // Analytics are a by-product: a missing or broken transcript must not stop the run.
          try {
            recordAnalytics({
              store,
              transcriptFile: transcriptFile(finishedId),
              task: task.id,
              sessionId: finishedId,
              segment: thisSegment,
              reason,
              briefPath: loaded.briefPath(task.id),
              verifyCommands: finalVerifySteps(config, specProjects(spec)).map(
                (step) => step.command,
              ),
            });
          } catch (error) {
            reporter.log('warn', `analytics for ${task.id} failed: ${errorMessage(error)}`);
          }
        }
        if (seen.snapshot !== null) {
          snapshots.set(account.name, seen.snapshot);
          usageStore.recordSnapshot(account.name, seen.snapshot);
          append(snapshotEvent(seen.snapshot, account.name));
        }
        sessionId = result.sessionId ?? sessionId;
        previous = result.cumulative;
        segment += 1;
        await checkHead(task.id, head);

        // RBD-24: only consecutive transient errors count against transientRetries.
        if (result.outcome !== 'error') errorRetries = 0;

        switch (result.outcome) {
          case 'interrupted':
            return { reason: 'interrupted' };
          case 'limit': {
            const now = clock.now();
            const until =
              result.limitResetsAt === null
                ? limitHitTarget(snapshots.get(account.name) ?? null, now)
                : waitTarget(result.limitResetsAt, now);
            blockedUntil.set(account.name, until);
            usageStore.recordBlock(account.name, until);
            // MAD-10: decided on what is known — no probe right after a limit hit.
            const choice = choose(account.name);
            if (choice.action === 'stop') return pausedWeekly;
            if (choice.action === 'wait' && (await waitFor(task.id, choice)) === 'stopped') {
              return stoppedWhileWaiting(task.id);
            }
            next = { reason: 'limit-resume', prompt: limitResumePrompt() };
            continue;
          }
          case 'no-call':
            if (reason === 'nudge') {
              await blockTask(
                task,
                'protocol',
                'ended without calling complete_task or block_task, also after a reminder',
              );
              return null;
            }
            next = { reason: 'nudge', prompt: noCallNudgePrompt() };
            continue;
          case 'blocked':
            if (result.toolCall?.tool === 'block_task') {
              const { reason: why, kind } = result.toolCall;
              await blockTask(task, 'agent', why, kind);
            } else {
              await blockTask(task, 'error', 'blocked without a block_task call');
            }
            return null;
          case 'max-turns':
            await blockTask(task, 'max-turns', `reached maxTurns (${config.maxTurns})`);
            return null;
          case 'error': {
            const error = result.error ?? 'session failed';
            if (!isTransientError(error) || errorRetries >= config.transientRetries) {
              await blockTask(task, 'error', error);
              return null;
            }
            const waitMs =
              TRANSIENT_WAITS_MS[Math.min(errorRetries, TRANSIENT_WAITS_MS.length - 1)] ?? 0;
            errorRetries += 1;
            reporter.log(
              'warn',
              `${task.id} session error (${shorten(error)}), retry ${errorRetries}/${config.transientRetries} in ${waitMs / 1000} s`,
            );
            const until = new Date(clock.now().getTime() + waitMs);
            if ((await wait(task.id, account.name, 'error-retry', until)) === 'stopped') {
              return stoppedWhileWaiting(task.id);
            }
            next = { reason: 'error-retry', prompt: errorRetryPrompt(error) };
            continue;
          }
          case 'completed':
            break;
        }

        if (result.toolCall?.tool !== 'complete_task') {
          await blockTask(task, 'error', 'completed without a complete_task call');
          return null;
        }
        const outcome = await settleCompleted(task, {
          payload: result.toolCall.payload,
          sessionId,
          verifyRound,
          fixRoundsLeft: config.verifyFixRounds - fixRounds,
          redReason: 'fix-rounds',
          onPayload: (payload) =>
            append({ t: 'task.completed', task: task.id, sessionId, payload }),
        });
        verifyRound += 1;
        if (outcome.kind === 'fix') {
          fixRounds += 1;
          next = { reason: 'verify-fix', prompt: outcome.prompt };
          continue;
        }
        return null;
      }
    };

    /** Continues the task's latest session (RBD-5), or starts fresh when it never had an id. */
    const continueLatest = (
      state: SpecState,
      task: SpecTask,
      current: TaskState,
      next: NextSegment,
      rounds: { fixRounds: number; verifyRound: number },
    ): SessionEntry => {
      const sessionId = current.lastSessionId;
      return {
        sessionId,
        segment: sessionId === null ? 0 : nextSegmentOf(state, task.id, sessionId),
        previous: sessionId === null ? null : cumulativeOf(state, task.id, sessionId),
        next,
        // The retry is the same attempt, not a new one.
        attempt: Math.max(1, current.attempts),
        ...rounds,
      };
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
      state: SpecState,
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
      return runSessions(task, continueLatest(state, task, current, next, NO_ROUNDS));
    };

    /** RBD-3 / RBD-4 / RBD-8: the verify stage on the recorded completion, with no agent. */
    const reverifyTask = async (
      task: SpecTask,
      state: SpecState,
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
          return runSessions(task, continueLatest(state, task, current, next, NO_ROUNDS));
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
          return runSessions(task, continueLatest(state, task, current, next, rounds));
        }
      }
    };

    /** One task, dispatched on its next action (RBD-2); null when it ended in a commit or a block. */
    const runTask = async (task: SpecTask, state: SpecState): Promise<RunEnd | null> => {
      const current = state.tasks.get(task.id);
      if (current === undefined) throw new Error(`unknown task ${task.id}`);
      const action = nextAction(current, options);
      if (action === 're-verify' && current.completed !== null) {
        return reverifyTask(task, state, current, current.completed);
      }
      if (action === 'retry' && current.block !== null) {
        return retryTask(task, state, current, current.block);
      }
      const crashed = current.status === 'interrupted';
      // RBD-17: after a lone restore the reducer already points at the task's latest session.
      const sessionId = crashed ? current.resumeSessionId : null;
      const conflicts = crashed ? pendingConflicts(store.read().events, task.id) : [];
      return runSessions(task, {
        sessionId,
        segment: sessionId === null ? 0 : current.nextSegment,
        previous: sessionId === null ? null : cumulativeOf(state, task.id, sessionId),
        next: { reason: 'crash-resume', prompt: crashResumePrompt(conflicts) },
        attempt: crashed ? Math.max(1, current.attempts) : current.attempts + 1,
        ...NO_ROUNDS,
      });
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
    for (const lock of locks.reverse()) lock.release();
  }
}
