import type { LimitWaitReason, SpecrunEvent } from '../events/eventSchema.js';
import type { Spec } from '../spec/specSchema.js';
import type { VerifyStepResult } from '../verify/verify.js';

export type ReporterLevel = 'info' | 'warn' | 'error';

export interface ActivityUpdate {
  task: string;
  tool: string;
  /** File path, command or pattern of the tool call; empty when the input has none. */
  detail: string;
}

export interface TurnUpdate {
  task: string;
  /** Turns of the task so far, all sessions included. */
  turns: number;
  /** Context size of the latest turn. */
  context: number;
  /** Cost of the task's finished segments (the SDK reports cost only at a segment's end). */
  costUsd: number;
}

export interface WaitingUpdate {
  until: Date;
  reason: LimitWaitReason;
  /** The account waited for; absent for the implicit one. */
  account?: string;
}

/** What the runner is doing between events, so a UI never looks stuck. */
export type RunPhase =
  | { kind: 'worktree'; path: string }
  | { kind: 'setup'; command: string }
  /** `worktree: false`: switching the main checkout to the spec branch. */
  | { kind: 'checkout'; branch: string }
  | { kind: 'usage' }
  | { kind: 'agent'; task: string }
  /** `steps`: the verify step names, in order. */
  | { kind: 'verify'; task: string; round: number; steps: string[] }
  /** CTD-10: the verify waits for another specrun's verify (`pid`) on the machine. */
  | { kind: 'verify-wait'; task: string; pid: number }
  /** A verify step finished; `next` runs now (null: verify is over). */
  | { kind: 'verify-step'; task: string; finished: VerifyStepResult; next: string | null }
  | { kind: 'commit'; task: string }
  /** IMD-13: the improve session on the finished specs; `deviations` it knows of, in total. */
  | { kind: 'improve'; specs: string[]; deviations: number }
  /** SRD-31: the session resolving the conflicts of merging the base into the shared branch. */
  | { kind: 'merge'; conflicts: string[] };

/**
 * The `task` of the improve session's activity and turn updates. Task ids can't contain spaces or
 * parentheses, so it never clashes with one.
 */
export const IMPROVE_ACTIVITY = '(improve)';

/** The `task` of the merge session's activity and turn updates; like `IMPROVE_ACTIVITY`. */
export const MERGE_ACTIVITY = '(merge)';

export interface RunPlan {
  /** The worktree's copy of the spec. */
  spec: Spec;
  /** The log before this run; later events arrive through `event`. */
  events: readonly SpecrunEvent[];
  /** `run --all`: which of the specs with work this is (1-based). */
  position?: { index: number; total: number };
}

/** Live updates for UIs; nothing here is persisted — the event log is the record. */
export interface RunReporter {
  /** Once per run, after the worktree exists and before the first event. */
  plan(plan: RunPlan): void;
  phase(phase: RunPhase): void;
  event(event: SpecrunEvent): void;
  activity(update: ActivityUpdate): void;
  turn(update: TurnUpdate): void;
  waiting(update: WaitingUpdate): void;
  log(level: ReporterLevel, message: string): void;
}

export const nullReporter: RunReporter = {
  plan: () => undefined,
  phase: () => undefined,
  event: () => undefined,
  activity: () => undefined,
  turn: () => undefined,
  waiting: () => undefined,
  log: () => undefined,
};
