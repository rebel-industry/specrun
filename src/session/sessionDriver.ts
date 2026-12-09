import { basename, join } from 'node:path';
import { z } from 'zod';
import { recordAnalytics } from '../analytics/recordAnalytics.js';
import type { Config } from '../config/configSchema.js';
import type {
  CompleteTaskPayload,
  NewEvent,
  SessionScope,
  SpecrunEvent,
} from '../events/eventSchema.js';
import type { SessionEntry, SessionReason } from '../events/taskState.js';
import { createGit, type Git } from '../git/git.js';
import type { Clock } from '../limits/clock.js';
import type { UsageSnapshot } from '../limits/usage.js';
import type { UsageStore } from '../limits/usageStore.js';
import { runCommand, type ProcessRunner } from '../process/run.js';
import { createAccountPool, type RunAccount } from '../runner/accountPool.js';
import {
  IMPROVE_ACTIVITY,
  MERGE_ACTIVITY,
  type RunPhase,
  type RunReporter,
} from '../runner/reporter.js';
import type { StopRequest } from '../runner/stopRequest.js';
import type { AgentSession, SegmentResult, SessionObserver } from './agentSession.js';
import { PART_SEPARATOR, type PromptParts } from './buildPrompt.js';
import {
  errorRetryPrompt,
  limitResumePrompt,
  mergeErrorRetryPrompt,
  mergeLimitResumePrompt,
  mergeReminderPrompt,
  noCallNudgePrompt,
} from './followUps.js';
import {
  improveErrorRetryPrompt,
  improveLimitResumePrompt,
  improveReminderPrompt,
} from './improvePrompt.js';
import type { ReportedImprovement, ToolCall } from './specrunTools.js';
import { isTransientError, TRANSIENT_WAITS_MS } from './transientError.js';

export interface SessionDriverDeps {
  /** Main checkout: names the transcripts' project folder. */
  repoRoot: string;
  /** In priority order (MAD-4). */
  accounts: readonly [RunAccount, ...RunAccount[]];
  /** MAD-7 / MAD-10: move past an account that only has to wait. */
  burn: boolean;
  clock: Clock;
  usageStore: UsageStore;
  reporter: RunReporter;
  /** Ends waits of every scope; the running improve or merge segment, too. */
  stop: StopRequest;
  /** Ctrl-C: aborts the running segment or wait. */
  signal: AbortSignal;
  sessions: { task: AgentSession; improve: AgentSession };
  /** Runs git for the HEAD check. Default: the real process runner. */
  run?: ProcessRunner;
}

export type ImprovePhase = Extract<RunPhase, { kind: 'improve' }>;

export type DriveScope =
  | { kind: 'task'; spec: string; task: string; briefPath: string }
  | { kind: 'improve'; owner: string; phase: ImprovePhase }
  | { kind: 'merge'; conflicts: readonly string[] };

/** What the scope's closing tool reported: `report_improvements` for improve, else `complete_task`. */
export type ClosingCall<S extends DriveScope> = S extends { kind: 'improve' }
  ? ReportedImprovement[]
  : CompleteTaskPayload;

/** `continue` resumes the same session with `prompt` (e.g. a verify fix round). */
export type Settle<T> =
  | { kind: 'done'; value: T }
  | { kind: 'continue'; reason: SessionReason; prompt: string }
  | { kind: 'fail'; why: string };

export interface DriveInput<T, S extends DriveScope = DriveScope> {
  scope: S;
  cwd: string;
  model: string;
  /** Read per segment: a task's uncommitted config change is in force during fix rounds. */
  config: () => Config;
  /** Called only on a fresh start and, with `compactAt`, for the compaction's task prompt (CTD-6). */
  prompt: () => { text: string; parts: PromptParts };
  compactAt: number | null;
  entry: SessionEntry;
  /** Turns and cost before this drive (a task's earlier sessions), added to `turn` updates. */
  base?: { turns: number; costUsd: number };
  /** Where the drive's events go, the account pool's included. */
  log: (event: NewEvent) => SpecrunEvent;
  /** The project's verify commands, for analytics. */
  verifyCommands: readonly string[];
  // A method, so a settle typed for one scope fits the driver's implementation for all of them.
  settle(call: ClosingCall<S>, session: { sessionId: string | null }): Promise<Settle<T>>;
}

export interface DriveCause {
  source: 'agent' | 'max-turns' | 'protocol' | 'error';
  reason: string;
  kind?: string;
}

export interface DriveTotals {
  /** The session the drive ended in; null when the SDK never reported one. */
  sessionId: string | null;
  /** Segments run by this drive. */
  segments: number;
  /** The account of the latest segment; null before the first. */
  account: string | null;
  turns: number;
  peakContext: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  durationMs: number;
}

/**
 * `weekly`: every account is weekly-low. `stopped`: a stop request ended a wait, or the running
 * improve or merge segment. `interrupted`: an abort.
 */
export type DriveEnd<T> =
  | { kind: 'settled'; value: T }
  | { kind: 'failed'; cause: DriveCause }
  | { kind: 'weekly' }
  | { kind: 'stopped' }
  | { kind: 'interrupted' };

export type DriveResult<T> = DriveEnd<T> & { totals: DriveTotals };

export interface SessionDriver {
  /** Never rejects on a session outcome, wait, stop or abort; only on I/O or programmer faults. */
  drive<T, S extends DriveScope>(input: DriveInput<T, S>): Promise<DriveResult<T>>;
}

/** What differs between a task, the improve and the merge session (DSD-3, DSD-4). */
interface ScopeProtocol {
  /** Names the session in warnings. */
  who: string;
  session: AgentSession;
  sessionScope: SessionScope;
  /** The task the pool's events carry; null: no task, switches not logged. */
  poolTask: string | null;
  phase: RunPhase;
  /** The `task` of activity and turn updates. */
  activity: string;
  /** Below `<transcriptsDir>/<basename(repoRoot)>`. */
  transcriptDir: string[];
  briefPath: string | null;
  limitPrompt: () => string;
  errorPrompt: (error: string) => string;
  reminderPrompt: () => string;
  /** A stop request ends the running segment too, not only waits. */
  stopsSegment: boolean;
  /** An agent commit: undone and logged, undone and warned, or left alone. */
  head: 'violation' | 'warn' | 'keep';
  closingTool: 'complete_task' | 'report_improvements';
  noCall: string;
  blocked: (call: ToolCall | null) => DriveCause;
  /** An interrupted segment that was neither aborted nor stopped. */
  interrupted: 'interrupted' | 'failed';
}

// Follow-up prompts carry none of the initial parts.
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };

const NO_BASE = { turns: 0, costUsd: 0 } as const;

const ToolInputSchema = z
  .object({
    file_path: z.string(),
    path: z.string(),
    command: z.string(),
    pattern: z.string(),
    description: z.string(),
  })
  .partial();

/** The file, path, command or pattern of a tool call, for the live activity line. */
export function toolDetail(input: unknown): string {
  const parsed = ToolInputSchema.safeParse(input);
  if (!parsed.success) return '';
  const { file_path, path, command, pattern, description } = parsed.data;
  const detail = file_path ?? path ?? command ?? pattern ?? description ?? '';
  return detail.split('\n')[0] ?? '';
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

function agentBlock(call: ToolCall | null): DriveCause {
  if (call?.tool === 'block_task') {
    return { source: 'agent', reason: call.reason, kind: call.kind };
  }
  return { source: 'error', reason: 'blocked without a block_task call' };
}

function protocolOf(scope: DriveScope, sessions: SessionDriverDeps['sessions']): ScopeProtocol {
  switch (scope.kind) {
    case 'task':
      return {
        who: scope.task,
        session: sessions.task,
        sessionScope: { kind: 'task', task: scope.task },
        poolTask: scope.task,
        phase: { kind: 'agent', task: scope.task },
        activity: scope.task,
        transcriptDir: [scope.spec, scope.task],
        briefPath: scope.briefPath,
        limitPrompt: limitResumePrompt,
        errorPrompt: errorRetryPrompt,
        reminderPrompt: noCallNudgePrompt,
        stopsSegment: false,
        head: 'violation',
        closingTool: 'complete_task',
        noCall: 'ended without calling complete_task or block_task, also after a reminder',
        blocked: agentBlock,
        interrupted: 'interrupted',
      };
    case 'improve':
      return {
        who: 'improve',
        session: sessions.improve,
        sessionScope: { kind: 'improve' },
        poolTask: null,
        phase: scope.phase,
        activity: IMPROVE_ACTIVITY,
        transcriptDir: [scope.owner, 'improve'],
        briefPath: null,
        limitPrompt: improveLimitResumePrompt,
        errorPrompt: improveErrorRetryPrompt,
        reminderPrompt: improveReminderPrompt,
        stopsSegment: true,
        head: 'warn',
        closingTool: 'report_improvements',
        noCall: 'ended without calling report_improvements, also after a reminder',
        blocked: () => ({ source: 'error', reason: 'the session ended blocked' }),
        interrupted: 'failed',
      };
    case 'merge':
      return {
        who: 'merge',
        session: sessions.task,
        sessionScope: { kind: 'merge' },
        poolTask: null,
        phase: { kind: 'merge', conflicts: [...scope.conflicts] },
        activity: MERGE_ACTIVITY,
        transcriptDir: ['all', 'merge'],
        briefPath: null,
        limitPrompt: mergeLimitResumePrompt,
        errorPrompt: mergeErrorRetryPrompt,
        reminderPrompt: mergeReminderPrompt,
        stopsSegment: true,
        head: 'keep',
        closingTool: 'complete_task',
        noCall: 'ended without calling complete_task, also after a reminder',
        blocked: agentBlock,
        interrupted: 'failed',
      };
  }
}

function closingCallOf(
  scope: DriveScope,
  call: ToolCall | null,
): CompleteTaskPayload | ReportedImprovement[] | null {
  if (scope.kind === 'improve') {
    return call?.tool === 'report_improvements' ? call.improvements : null;
  }
  return call?.tool === 'complete_task' ? call.payload : null;
}

function emptyTotals(sessionId: string | null): DriveTotals {
  return {
    sessionId,
    segments: 0,
    account: null,
    turns: 0,
    peakContext: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0,
    durationMs: 0,
  };
}

function addSegment(totals: DriveTotals, stats: SegmentResult['stats']): void {
  totals.segments += 1;
  totals.turns += stats.turns;
  totals.peakContext = Math.max(totals.peakContext, stats.peakContext);
  totals.inputTokens += stats.inputTokens;
  totals.outputTokens += stats.outputTokens;
  totals.cacheRead += stats.cacheRead;
  totals.cacheWrite += stats.cacheWrite;
  totals.costUsd += stats.costUsd;
  totals.durationMs += stats.durationMs;
}

/**
 * DSD-1 – DSD-6: the one loop that drives an agent session segment by segment — pause checks,
 * account switches, limit waits, transient retries, reminders, the HEAD policy and the
 * `session.*` events — for a task, the improve session or the merge session.
 */
export function createSessionDriver(deps: SessionDriverDeps): SessionDriver {
  const { repoRoot, clock, reporter, stop, signal } = deps;
  const run = deps.run ?? runCommand;
  // The pool lives as long as the driver, so the sticky account and blocks span drives;
  // its events go to the log of the drive that is running.
  let activeLog: ((event: NewEvent) => SpecrunEvent) | null = null;
  const pool = createAccountPool({
    accounts: deps.accounts,
    burn: deps.burn,
    clock,
    usageStore: deps.usageStore,
    reporter,
    stop,
    signal,
    append: (event) => {
      if (activeLog === null) throw new Error('the account pool logged outside a drive');
      return activeLog(event);
    },
  });

  /** An abort rejects a pool wait; the drive reports it as `interrupted` instead. */
  const unlessAborted = async <R>(wait: () => Promise<R>): Promise<R | 'aborted'> => {
    try {
      return await wait();
    } catch (error) {
      if (isAbort(error) || signal.aborted) return 'aborted';
      throw error;
    }
  };

  /** SRD-6: the runner owns git — an agent commit is undone, its changes kept. */
  const checkHead = async (
    git: Git,
    protocol: ScopeProtocol,
    before: string,
    log: (event: NewEvent) => SpecrunEvent,
  ): Promise<void> => {
    const after = await git.head();
    if (after === before) return;
    await git.resetSoft(before);
    const moved = `${before.slice(0, 7)} → ${after.slice(0, 7)}`;
    if (protocol.head === 'violation' && protocol.poolTask !== null) {
      log({
        t: 'protocol.violation',
        task: protocol.poolTask,
        kind: 'agent-commit',
        detail: `HEAD moved ${moved}; soft-reset, changes kept`,
      });
    } else {
      reporter.log('warn', `${protocol.who} session moved HEAD ${moved}; soft-reset`);
    }
  };

  const drive = async <T>(input: DriveInput<T>): Promise<DriveResult<T>> => {
    const { scope, entry, log } = input;
    const protocol = protocolOf(scope, deps.sessions);
    const git = createGit(input.cwd, run);
    const base = input.base ?? NO_BASE;
    const totals = emptyTotals(entry.sessionId);
    const end = (result: DriveEnd<T>): DriveResult<T> => ({ ...result, totals });

    // Improve and merge: a stop request or an abort ends the running segment, too.
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    const unsubscribe = protocol.stopsSegment ? stop.onRequest(abort) : (): void => undefined;
    if (protocol.stopsSegment) signal.addEventListener('abort', abort, { once: true });

    let { sessionId, segment, previous, next } = entry;
    // MAD-9: chosen in priority order at the drive's start, then sticky.
    let account: RunAccount | null = null;
    let errorRetries = 0;
    let reminded = false;
    activeLog = log;
    try {
      for (;;) {
        if (protocol.stopsSegment) {
          if (signal.aborted) return end({ kind: 'interrupted' });
          if (stop.requested) return end({ kind: 'stopped' });
        }
        const pause = await unlessAborted(() =>
          pool.pauseCheck(protocol.poolTask, account?.name ?? null),
        );
        if (pause === 'aborted') return end({ kind: 'interrupted' });
        if (pause === 'stop') return end({ kind: 'weekly' });
        if (pause === 'stopped') return end({ kind: 'stopped' });
        account = pause;
        pool.switchTo(protocol.poolTask, account);
        totals.account = account.name;
        const config = input.config();

        let reason = next.reason;
        let prompt = next.prompt;
        let parts = NO_PARTS;
        // Built for a resumed segment too when it compacts: the hook puts it back (CTD-6).
        const built = sessionId === null || input.compactAt !== null ? input.prompt() : null;
        if (sessionId === null && built !== null) {
          // No session to resume (first segment, or the SDK never reported an id): start fresh.
          if (scope.kind === 'task') {
            // RBD-5: a retry without a session to continue gets the retry text after the brief.
            const retry = reason === 'block-retry';
            reason = retry ? 'block-retry' : 'start';
            prompt = retry ? `${built.text.trimEnd()}${PART_SEPARATOR}${prompt}\n` : built.text;
            parts = built.parts;
          } else {
            prompt = reason === 'start' ? built.text : `${built.text}\n${prompt}\n`;
          }
          segment = 0;
          previous = null;
        }
        const compaction =
          input.compactAt === null || built === null
            ? null
            : { window: input.compactAt, taskPrompt: built.text };

        reporter.phase(protocol.phase);
        log({
          t: 'session.started',
          scope: protocol.sessionScope,
          account: account.name,
          sessionId,
          segment,
          attempt: scope.kind === 'task' ? entry.attempt : 1,
          model: input.model,
          reason,
          prompt: parts,
        });

        const before = { turns: base.turns + totals.turns, costUsd: base.costUsd + totals.costUsd };
        const seen: { snapshot: UsageSnapshot | null; turns: number } = {
          snapshot: null,
          turns: 0,
        };
        const observer: SessionObserver = {
          onToolUse: (tool, toolInput) =>
            reporter.activity({ task: protocol.activity, tool, detail: toolDetail(toolInput) }),
          onUsage: (snapshot) => (seen.snapshot = snapshot),
          onTurn: (turn) => {
            seen.turns += 1;
            reporter.turn({
              task: protocol.activity,
              turns: before.turns + seen.turns,
              context: turn.context,
              costUsd: before.costUsd,
            });
          },
        };
        const head = protocol.head === 'keep' ? null : await git.head();
        const thisSegment = segment;
        const transcriptFile = (id: string): string =>
          join(
            config.transcriptsDir,
            basename(repoRoot),
            ...protocol.transcriptDir,
            `${id}-${thisSegment}.jsonl.gz`,
          );
        const result = await protocol.session.run(
          {
            prompt,
            cwd: input.cwd,
            model: input.model,
            maxTurns: config.maxTurns,
            resumeSessionId: sessionId,
            previous: sessionId === null ? null : previous,
            transcriptFile,
            // RBD-18: logged at once, so a hard crash mid-session can still resume it.
            onSessionId: (id) =>
              log({
                t: 'session.identified',
                scope: protocol.sessionScope,
                sessionId: id,
                segment: thisSegment,
              }),
            signal: protocol.stopsSegment ? controller.signal : signal,
            env: account.env,
            compaction,
          },
          observer,
        );
        const finishedId = result.sessionId ?? sessionId;
        log({
          t: 'session.finished',
          scope: protocol.sessionScope,
          account: account.name,
          sessionId: finishedId,
          segment,
          outcome: result.outcome,
          ...(result.error === null ? {} : { error: result.error }),
          ...result.stats,
        });
        addSegment(totals, result.stats);
        totals.sessionId = finishedId;
        if (finishedId !== null) {
          // Analytics are a by-product: a missing or broken transcript must not stop the run.
          try {
            recordAnalytics({
              store: { append: log },
              transcriptFile: transcriptFile(finishedId),
              scope: protocol.sessionScope,
              sessionId: finishedId,
              segment: thisSegment,
              reason,
              briefPath: protocol.briefPath,
              verifyCommands: input.verifyCommands,
            });
          } catch (error) {
            reporter.log('warn', `analytics for ${protocol.who} failed: ${errorMessage(error)}`);
          }
        }
        if (seen.snapshot !== null) pool.recordSnapshot(account.name, seen.snapshot);
        sessionId = finishedId;
        previous = result.cumulative;
        segment += 1;
        if (head !== null) await checkHead(git, protocol, head, log);

        // RBD-24: only consecutive transient errors count against transientRetries.
        if (result.outcome !== 'error') errorRetries = 0;

        switch (result.outcome) {
          case 'interrupted':
            if (signal.aborted) return end({ kind: 'interrupted' });
            if (protocol.interrupted === 'interrupted') return end({ kind: 'interrupted' });
            if (stop.requested) return end({ kind: 'stopped' });
            return end({
              kind: 'failed',
              cause: { source: 'error', reason: 'the session was interrupted' },
            });
          case 'limit': {
            const name = account.name;
            const hit = await unlessAborted(() =>
              pool.limitHit(protocol.poolTask, name, result.limitResetsAt),
            );
            if (hit === 'aborted') return end({ kind: 'interrupted' });
            if (hit === 'stop') return end({ kind: 'weekly' });
            if (hit === 'stopped') return end({ kind: 'stopped' });
            next = { reason: 'limit-resume', prompt: protocol.limitPrompt() };
            continue;
          }
          case 'no-call': {
            // A task is reminded again after other follow-ups; improve and merge only once.
            const alreadyReminded = scope.kind === 'task' ? reason === 'nudge' : reminded;
            if (alreadyReminded) {
              return end({
                kind: 'failed',
                cause: { source: 'protocol', reason: protocol.noCall },
              });
            }
            reminded = true;
            next = { reason: 'nudge', prompt: protocol.reminderPrompt() };
            continue;
          }
          case 'blocked':
            return end({ kind: 'failed', cause: protocol.blocked(result.toolCall) });
          case 'max-turns':
            return end({
              kind: 'failed',
              cause: { source: 'max-turns', reason: `reached maxTurns (${config.maxTurns})` },
            });
          case 'error': {
            const error = result.error ?? 'session failed';
            if (!isTransientError(error) || errorRetries >= config.transientRetries) {
              return end({ kind: 'failed', cause: { source: 'error', reason: error } });
            }
            const waitMs =
              TRANSIENT_WAITS_MS[Math.min(errorRetries, TRANSIENT_WAITS_MS.length - 1)] ?? 0;
            errorRetries += 1;
            reporter.log(
              'warn',
              `${protocol.who} session error (${shorten(error)}), retry ${errorRetries}/${config.transientRetries} in ${waitMs / 1000} s`,
            );
            const until = new Date(clock.now().getTime() + waitMs);
            const name = account.name;
            const waited = await unlessAborted(() =>
              pool.wait(protocol.poolTask, name, 'error-retry', until),
            );
            if (waited === 'aborted') return end({ kind: 'interrupted' });
            if (waited === 'stopped') return end({ kind: 'stopped' });
            next = { reason: 'error-retry', prompt: protocol.errorPrompt(error) };
            continue;
          }
          case 'completed':
            break;
        }

        const call = closingCallOf(scope, result.toolCall);
        if (call === null) {
          return end({
            kind: 'failed',
            cause: { source: 'error', reason: `completed without a ${protocol.closingTool} call` },
          });
        }
        const settled = await input.settle(call, { sessionId });
        switch (settled.kind) {
          case 'done':
            return end({ kind: 'settled', value: settled.value });
          case 'fail':
            return end({ kind: 'failed', cause: { source: 'error', reason: settled.why } });
          case 'continue':
            next = { reason: settled.reason, prompt: settled.prompt };
            continue;
        }
      }
    } finally {
      activeLog = null;
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
  };

  return { drive };
}
