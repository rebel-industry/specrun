import type { SessionScope, SpecrunEvent } from '../events/eventSchema.js';
import { formatTokens, formatUsd } from '../progress/renderProgress.js';
import type { RunPhase } from '../runner/reporter.js';
import type { Spec } from '../spec/specSchema.js';

/** Events without an account (or on `default`) render as before multi-account support. */
function otherAccount(account: string | undefined): string | null {
  return account === undefined || account === DEFAULT_ACCOUNT ? null : account;
}

const DEFAULT_ACCOUNT = 'default';

export type Tone = 'red' | 'green' | 'yellow' | 'dim';

/** A piece of a log line; the line reporter paints it with ANSI, the dashboard with `<Text>`. */
export interface Segment {
  text: string;
  tone?: Tone;
}

export interface EventFormatter {
  plan(spec: Spec): void;
  event(event: SpecrunEvent): Segment[] | null;
  /** Only the phases no event announces get a line; the rest show in the dashboard only. */
  phase(phase: RunPhase): Segment[] | null;
}

interface TaskTally {
  turns: number;
  peak: number;
  cost: number;
}

export function clockTime(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** `session 90 % left · resets 06:30 · weekly 63 % left`; null windows are left out. */
export function usageText(usage: {
  sessionLeft: number | null;
  sessionResetsAt: Date | null;
  weeklyLeft: number | null;
}): string {
  const parts: string[] = [];
  if (usage.sessionLeft !== null) parts.push(`session ${Math.round(usage.sessionLeft)} % left`);
  if (usage.sessionResetsAt !== null) {
    parts.push(`resets ${clockTime(usage.sessionResetsAt).slice(0, 5)}`);
  }
  if (usage.weeklyLeft !== null) parts.push(`weekly ${Math.round(usage.weeklyLeft)} % left`);
  return parts.length === 0 ? 'unknown' : parts.join(' · ');
}

/** `14s`, `2m 05s`: verify steps take seconds to minutes. */
export function stepDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** `exploring the code of a, b (3 deviations)`; shared by the log line and the dashboard. */
export function improveText(phase: { specs: readonly string[]; deviations: number }): string {
  const n = phase.deviations;
  return `exploring the code of ${phase.specs.join(', ')} (${n} ${n === 1 ? 'deviation' : 'deviations'})`;
}

/** `resolving conflicts in a.ts, b.ts`; shared by the log line and the dashboard (DSD-16). */
export function mergeText(phase: { conflicts: readonly string[] }): string {
  return `resolving conflicts in ${phase.conflicts.join(', ')}`;
}

const STRENGTH_LABELS = [
  ['strong', 'strong'],
  ['worth-exploring', 'worth exploring'],
  ['speculative', 'speculative'],
] as const;

type FinishedImprove = Extract<SpecrunEvent, { t: 'improve.finished' }>;

/** DSD-9: only the owner spec's event is forwarded, so every one it gets is printed. */
function improveFinishedLine(event: FinishedImprove): Segment[] {
  switch (event.outcome) {
    case 'reported': {
      const count = event.improvements.length;
      if (count === 0) return one('improve: no findings');
      const parts = STRENGTH_LABELS.flatMap(([strength, label]) => {
        const n = event.improvements.filter((item) => item.strength === strength).length;
        return n === 0 ? [] : [`${n} ${label}`];
      });
      const found = `${count} ${count === 1 ? 'finding' : 'findings'} (${parts.join(', ')})`;
      const line: Segment[] = [{ text: `✔ improve: ${found}`, tone: 'green' }];
      // Only legacy events carry stats; new sessions report their cost in session events.
      return event.stats === null
        ? line
        : [...line, { text: ` · ${formatUsd(event.stats.costUsd)}` }];
    }
    case 'failed':
      return one(`improve failed: ${event.error ?? 'unknown'}`, 'yellow');
    case 'stopped':
      return one('improve stopped');
  }
}

const one = (text: string, tone?: Tone): Segment[] => [
  tone === undefined ? { text } : { text, tone },
];

/** DSD-8: a task session names the task and its title; improve and merge sessions their kind. */
function sessionName(scope: SessionScope, titles: ReadonlyMap<string, string>): string {
  if (scope.kind !== 'task') return scope.kind;
  const title = titles.get(scope.task);
  return title === undefined ? scope.task : `${scope.task} ${title}`;
}

/** Milestone lines of a run, shared by the line reporter and the dashboard's log. */
export function createEventFormatter(): EventFormatter {
  const tallies = new Map<string, TaskTally>();
  const titles = new Map<string, string>();

  return {
    plan(spec) {
      for (const task of spec.tasks) titles.set(task.id, task.title);
    },
    phase(phase) {
      switch (phase.kind) {
        case 'worktree':
          return one(`creating worktree ${phase.path}`);
        case 'setup':
          return one(`setup: ${phase.command}`);
        case 'checkout':
          return one(`switching the checkout to ${phase.branch}`);
        // A check can take minutes; without this line the log sits on "reported complete".
        case 'verify':
          return one(`verify ${phase.task} round ${phase.round}: ${phase.steps.join(' → ')} …`);
        case 'verify-wait':
          return one(`verify ${phase.task} waits for another specrun verify (pid ${phase.pid}) …`);
        case 'verify-step': {
          const { name, ok, durationMs, rerun } = phase.finished;
          const took = stepDuration(durationMs);
          return [
            { text: `verify ${phase.task} ${name}: ` },
            ok
              ? { text: `${rerun ? 'ok on rerun' : 'ok'} (${took})`, tone: 'green' }
              : { text: `${rerun ? 'failed twice' : 'failed'} (${took})`, tone: 'red' },
          ];
        }
        case 'improve':
          return one(`improve · ${improveText(phase)}`);
        case 'merge':
          return one(`merge · ${mergeText(phase)}`);
        default:
          return null;
      }
    },
    event(event) {
      switch (event.t) {
        case 'run.started':
          return one(`run started: ${event.spec} on ${event.branch}`);
        case 'run.finished': {
          const message = event.message === undefined ? '' : ` — ${event.message}`;
          return one(`run finished: ${event.reason}${message}`);
        }
        case 'session.started': {
          const name = sessionName(event.scope, titles);
          const account = otherAccount(event.account);
          const on = account === null ? '' : ` on ${account}`;
          return one(`▶ ${name} (${event.reason}, ${event.model})${on}`);
        }
        case 'session.finished': {
          const { scope } = event;
          if (scope.kind === 'task') {
            const tally = tallies.get(scope.task) ?? { turns: 0, peak: 0, cost: 0 };
            tallies.set(scope.task, {
              turns: tally.turns + event.turns,
              peak: Math.max(tally.peak, event.peakContext),
              cost: tally.cost + event.costUsd,
            });
          }
          const error = event.error === undefined ? '' : `: ${event.error}`;
          const who = scope.kind === 'task' ? scope.task : scope.kind;
          return one(`■ ${who} session ended (${event.outcome}${error})`);
        }
        case 'task.completed':
          return one(
            `${event.task} reported complete: ${event.payload.summary.split('\n')[0] ?? ''}`,
          );
        case 'verify.finished': {
          const failed = event.steps
            .filter((step) => !step.ok)
            .map((step) => (step.rerun ? `${step.name}, failed twice` : step.name));
          const flaky = event.steps.filter((step) => step.ok && step.rerun).map((s) => s.name);
          return [
            { text: `verify ${event.task} round ${event.round}: ` },
            event.ok
              ? {
                  text: flaky.length > 0 ? `ok (on rerun: ${flaky.join(', ')})` : 'ok',
                  tone: 'green',
                }
              : { text: `failed (${failed.join(', ')})`, tone: 'red' },
          ];
        }
        case 'task.committed': {
          const t = tallies.get(event.task) ?? { turns: 0, peak: 0, cost: 0 };
          const stats = `${t.turns} turns · peak ${formatTokens(t.peak)} · ${formatUsd(t.cost)}`;
          return [
            { text: `✔ ${event.task} committed ${event.commit.slice(0, 7)}`, tone: 'green' },
            { text: ` · ${stats}` },
          ];
        }
        case 'task.blocked':
          return one(`✖ ${event.task} blocked (${event.source}): ${event.reason}`, 'red');
        case 'limit.wait': {
          const account = otherAccount(event.account);
          const who = account === null ? '' : `${account} `;
          return one(
            `⏳ ${who}waiting until ${clockTime(new Date(event.until))} (${event.reason})`,
            'yellow',
          );
        }
        case 'account.switched':
          return one(
            `⇄ ${event.task} account ${event.from} → ${event.to} (${event.reason})`,
            'yellow',
          );
        case 'usage.snapshot': {
          const account = otherAccount(event.account);
          return one(
            `usage${account === null ? '' : ` ${account}`}: ${usageText({
              sessionLeft: event.sessionLeft,
              sessionResetsAt:
                event.sessionResetsAt === null ? null : new Date(event.sessionResetsAt),
              weeklyLeft: event.weeklyLeft,
            })}`,
            'dim',
          );
        }
        case 'budget.exceeded':
          return one(
            `! ${event.task} over budget (${event.turns} turns, ${formatUsd(event.costUsd)})`,
            'yellow',
          );
        case 'protocol.violation':
          return one(`! ${event.task} protocol violation: ${event.detail}`, 'yellow');
        case 'config.committed': {
          const where =
            event.propagation.status === 'picked'
              ? `, picked onto ${event.propagation.branch}`
              : event.propagation.status === 'skipped'
                ? `, not in the main checkout: ${event.propagation.reason}`
                : '';
          return one(
            `⚙ ${event.task} config committed ${event.commit.slice(0, 7)}${where}`,
            event.propagation.status === 'skipped' ? 'yellow' : 'dim',
          );
        }
        case 'improve.finished':
          return improveFinishedLine(event);
        default:
          return null;
      }
    },
  };
}
