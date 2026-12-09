import { z } from 'zod';
import { SIZE_NAMES } from '../config/configSchema.js';

export const EVENT_VERSION = 1;

// Plain (non-strict) objects: fields added by a newer specrun are stripped, not rejected.
const EVENT_BASE = {
  v: z.literal(EVENT_VERSION),
  at: z.iso.datetime({ offset: true }),
  runId: z.string().min(1),
};

const IsoOrNull = z.iso.datetime({ offset: true }).nullable();
const PercentLeft = z.number().min(0).max(100).nullable();
const Count = z.number().int().min(0);
const Segment = z.number().int().min(0);
// Missing on events written before multi-account support: read it as `default` (MAD-12).
const AccountName = z.string().optional();

export const DEVIATION_KINDS = [
  'spec-bug',
  'ambiguity',
  'constraint',
  'test-trap',
  'scope',
] as const;

/** The question the agent would have asked a human, the options it weighed and its pick. */
export const DeviationQuestionSchema = z
  .object({
    text: z.string().min(1),
    options: z.array(z.string().min(1)).min(2),
    chosen: z.string().min(1),
  })
  .refine((question) => question.options.includes(question.chosen), {
    message: 'chosen must be one of options',
    path: ['chosen'],
  });
export type DeviationQuestion = z.infer<typeof DeviationQuestionSchema>;

export const DeviationSchema = z.object({
  kind: z.enum(DEVIATION_KINDS),
  decision: z.string().optional(),
  what: z.string(),
  why: z.string(),
  question: DeviationQuestionSchema.optional(),
});
export type Deviation = z.infer<typeof DeviationSchema>;

export const CompleteTaskPayloadSchema = z.object({
  summary: z.string(),
  commitMessage: z.string(),
  notes: z.array(z.string()).max(15),
  deviations: z.array(DeviationSchema),
});
export type CompleteTaskPayload = z.infer<typeof CompleteTaskPayloadSchema>;

export const RunStartedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('run.started'),
  spec: z.string(),
  branch: z.string(),
  base: z.string(),
  version: z.string(),
  options: z.record(z.string(), z.unknown()),
});

export const RunFinishedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('run.finished'),
  // `stopped`: the user asked to stop after the current task (first Ctrl+C or `s`).
  reason: z.enum(['done', 'checkpoint', 'paused-weekly', 'failed', 'interrupted', 'stopped']),
  message: z.string().optional(),
});

export const UsageSnapshotEventSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('usage.snapshot'),
  sessionLeft: PercentLeft,
  sessionResetsAt: IsoOrNull,
  weeklyLeft: PercentLeft,
  weeklyResetsAt: IsoOrNull,
  source: z.enum(['event', 'probe']),
  account: AccountName,
});

/** `error-retry`: waiting out the pause before a task blocked by an SDK error is retried. */
export const LIMIT_WAIT_REASONS = ['session-low', 'limit-hit', 'error-retry'] as const;
export type LimitWaitReason = (typeof LIMIT_WAIT_REASONS)[number];

export const LimitWaitSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('limit.wait'),
  task: z.string().optional(),
  reason: z.enum(LIMIT_WAIT_REASONS),
  until: z.iso.datetime({ offset: true }),
  account: AccountName,
});

export const ACCOUNT_SWITCH_REASONS = [
  'weekly-low',
  'session-low',
  'limit-hit',
  'priority',
] as const;

/** A task moved to another Claude account between segments (MAD-9, MAD-12). */
export const AccountSwitchedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('account.switched'),
  task: z.string(),
  from: z.string(),
  to: z.string(),
  reason: z.enum(ACCOUNT_SWITCH_REASONS),
});

export const SESSION_REASONS = [
  'start',
  'verify-fix',
  'limit-resume',
  'nudge',
  'crash-resume',
  'block-retry',
  'error-retry',
] as const;

/**
 * DSD-7: whose session a `session.*` / `analytics.session` event belongs to — a task's, the
 * improve session's or the merge session's. Legacy lines name a `task` and are upgraded on read.
 */
export const SessionScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), task: z.string() }),
  z.object({ kind: z.literal('improve') }),
  z.object({ kind: z.literal('merge') }),
]);
export type SessionScope = z.infer<typeof SessionScopeSchema>;

export const SessionStartedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('session.started'),
  scope: SessionScopeSchema,
  sessionId: z.string().nullable(),
  segment: Segment,
  attempt: z.number().int().min(1),
  model: z.string(),
  reason: z.enum(SESSION_REASONS),
  prompt: z.object({ protocol: Count, spec: Count, brief: Count, deps: Count }),
  account: AccountName,
});

/**
 * RBD-18: a new session's id, as soon as the SDK reports it — so a hard crash before
 * `session.finished` can still resume the session. Resumed segments know their id and skip it.
 */
export const SessionIdentifiedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('session.identified'),
  scope: SessionScopeSchema,
  sessionId: z.string().min(1),
  segment: Segment,
});

export const SESSION_OUTCOMES = [
  'completed',
  'blocked',
  'no-call',
  'limit',
  'max-turns',
  'interrupted',
  'error',
] as const;

export const SessionFinishedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('session.finished'),
  scope: SessionScopeSchema,
  // null when the SDK failed before reporting a session id.
  sessionId: z.string().nullable(),
  segment: Segment,
  outcome: z.enum(SESSION_OUTCOMES),
  error: z.string().optional(),
  turns: Count,
  peakContext: Count,
  inputTokens: Count,
  outputTokens: Count,
  cacheRead: Count,
  cacheWrite: Count,
  costUsd: z.number().min(0),
  durationMs: z.number().min(0),
  account: AccountName,
});

export const TaskCompletedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('task.completed'),
  task: z.string(),
  sessionId: z.string().nullable(),
  payload: CompleteTaskPayloadSchema,
});

export const VerifyFinishedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('verify.finished'),
  task: z.string(),
  round: Segment,
  ok: z.boolean(),
  durationMs: z.number().min(0),
  steps: z.array(
    z.object({
      name: z.string(),
      ok: z.boolean(),
      durationMs: z.number().min(0),
      /** The step ran twice (CTD-9). */
      rerun: z.literal(true).optional(),
    }),
  ),
  log: z.string(),
  /** Full git tree hash of the staged work the steps checked. */
  tree: z.string().optional(),
});

export const TaskCommittedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('task.committed'),
  task: z.string(),
  commit: z.string().min(1),
  filesChanged: Count,
  insertions: Count,
  deletions: Count,
});

export const BLOCK_SOURCES = ['agent', 'verify', 'max-turns', 'protocol', 'error'] as const;
export type BlockSource = (typeof BLOCK_SOURCES)[number];

export const TaskBlockedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('task.blocked'),
  task: z.string(),
  reason: z.string(),
  source: z.enum(BLOCK_SOURCES),
  kind: z.string().optional(),
  parkedRef: z.string().optional(),
});

/** RBD-7: the parked work of a blocked task is back in the worktree (not on an aborted restore). */
export const TaskRestoredSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('task.restored'),
  task: z.string(),
  parkedRef: z.string(),
  mode: z.enum(['verify', 'session']),
  conflicts: z.array(z.string()),
});

export const BudgetExceededSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('budget.exceeded'),
  task: z.string(),
  size: z.string(),
  turns: Count,
  costUsd: z.number().min(0),
  limit: z.object({ turns: Count, usd: z.number().min(0) }),
});

export const ProtocolViolationSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('protocol.violation'),
  task: z.string(),
  kind: z.literal('agent-commit'),
  detail: z.string(),
});

/** SRD-41: a task's change of `specrun.config.json`, committed on its own before the task. */
export const ConfigCommittedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('config.committed'),
  task: z.string(),
  commit: z.string().min(1),
  addedSteps: z.array(z.string()),
  removedSteps: z.array(z.string()),
  changedSteps: z.array(z.string()),
  setupChanged: z.boolean(),
  otherKeys: z.array(z.string()),
  /** `in-place`: the spec runs in the main checkout, so the config there is already the new one. */
  propagation: z.discriminatedUnion('status', [
    z.object({ status: z.literal('picked'), branch: z.string(), commit: z.string().min(1) }),
    z.object({ status: z.literal('skipped'), reason: z.string() }),
    z.object({ status: z.literal('in-place') }),
  ]),
});

export const ManualStatusSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('manual.status'),
  task: z.string(),
  status: z.enum(['todo', 'done', 'blocked']),
  reason: z.string(),
});

/** `specrun review` marks what the user went through, so later reviews skip it. */
export const DeviationsReviewedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('deviations.reviewed'),
  /** `id` = `deviationId`: the same deviation reported again keeps counting as reviewed. */
  deviations: z.array(z.object({ task: z.string(), id: z.string().min(1) })).min(1),
});

export const AnalyticsSessionSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('analytics.session'),
  scope: SessionScopeSchema,
  sessionId: z.string(),
  segment: Segment,
  analyzerVersion: z.number().int().min(1),
  // Typed by the analytics module; the log only guarantees it is present.
  metrics: z.unknown(),
});

/** Token metrics of an interactive Claude Code session; tokens only, no USD (PLD-6). */
export const PlanMetricsSchema = z.object({
  turns: Count,
  inputTokens: Count,
  outputTokens: Count,
  cacheRead: Count,
  cacheWrite: Count,
  peakContext: Count,
  models: z.array(z.string()),
  subagents: z.object({
    files: Count,
    turns: Count,
    inputTokens: Count,
    outputTokens: Count,
    cacheRead: Count,
    cacheWrite: Count,
  }),
});
export type PlanMetrics = z.infer<typeof PlanMetricsSchema>;

/** One `specrun plan` session; carries no `task`, so task state ignores it. */
export const PlanSessionSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('plan.session'),
  sessionId: z.string(),
  resumed: z.boolean(),
  exitCode: z.number().int(),
  // null when the transcript could not be found.
  metrics: PlanMetricsSchema.nullable(),
});

export const IMPROVEMENT_STRENGTHS = ['strong', 'worth-exploring', 'speculative'] as const;

/** IMD-15: one finding of an improve session; `spec` and `id` are added by `improvementEntries`. */
export const ImprovementSchema = z.object({
  title: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
  features: z.array(z.string().min(1)),
  problem: z.string().min(1),
  solution: z.string().min(1),
  benefit: z.string().min(1),
  /** ASCII sketches of the design before and after the change. */
  sketch: z.object({ before: z.string(), after: z.string() }),
  strength: z.enum(IMPROVEMENT_STRENGTHS),
  size: z.enum(SIZE_NAMES),
  /** `deviationId`s of the deviations that led to the finding. */
  deviations: z.array(z.string().min(1)),
});
export type Improvement = z.infer<typeof ImprovementSchema>;

export const IMPROVE_OUTCOMES = ['reported', 'failed', 'stopped'] as const;

/** Totals over every segment of an improve session. */
export const ImproveStatsSchema = z.object({
  turns: Count,
  peakContext: Count,
  inputTokens: Count,
  outputTokens: Count,
  cacheRead: Count,
  cacheWrite: Count,
  costUsd: z.number().min(0),
  durationMs: z.number().min(0),
});
export type ImproveStats = z.infer<typeof ImproveStatsSchema>;

/**
 * IMD-18: one per spec of the run, without `task`. Only the owner's event (the run's last spec)
 * carries `stats`, so the session's cost counts once.
 */
export const ImproveFinishedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('improve.finished'),
  outcome: z.enum(IMPROVE_OUTCOMES),
  error: z.string().optional(),
  // null when the SDK failed before reporting a session id.
  sessionId: z.string().nullable(),
  model: z.string(),
  account: AccountName,
  /** This spec's findings, strongest first; a `reported` event replaces the earlier ones. */
  improvements: z.array(ImprovementSchema),
  stats: ImproveStatsSchema.nullable(),
});

/** Improvement ids (`improvementId`) the user went through. */
export const ImprovementsReviewedSchema = z.object({
  ...EVENT_BASE,
  t: z.literal('improvements.reviewed'),
  improvements: z.array(z.string().min(1)).min(1),
});

export const EventSchema = z.discriminatedUnion('t', [
  RunStartedSchema,
  RunFinishedSchema,
  UsageSnapshotEventSchema,
  LimitWaitSchema,
  AccountSwitchedSchema,
  SessionStartedSchema,
  SessionIdentifiedSchema,
  SessionFinishedSchema,
  TaskCompletedSchema,
  VerifyFinishedSchema,
  TaskCommittedSchema,
  TaskBlockedSchema,
  TaskRestoredSchema,
  BudgetExceededSchema,
  ProtocolViolationSchema,
  ConfigCommittedSchema,
  ManualStatusSchema,
  DeviationsReviewedSchema,
  AnalyticsSessionSchema,
  PlanSessionSchema,
  ImproveFinishedSchema,
  ImprovementsReviewedSchema,
]);
export type SpecrunEvent = z.infer<typeof EventSchema>;
export type EventType = SpecrunEvent['t'];
export type EventOf<T extends EventType> = Extract<SpecrunEvent, { t: T }>;

export const EVENT_TYPES: ReadonlySet<string> = new Set<EventType>(
  EventSchema.options.map((option) => option.shape.t.value),
);

type Stamp = 'v' | 'at' | 'runId';
/** What callers append; the store stamps `v`, `at` and `runId`. */
export type NewEvent = SpecrunEvent extends infer E
  ? E extends SpecrunEvent
    ? Omit<E, Stamp>
    : never
  : never;
