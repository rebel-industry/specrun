import type { Clock } from '../../src/limits/clock.js';
import type { UsageSnapshot } from '../../src/limits/usage.js';
import { NO_USAGE_STORE, type UsageStore } from '../../src/limits/usageStore.js';
import type { ProcessRunner } from '../../src/process/run.js';
import type { RunAccount } from '../../src/runner/accountPool.js';
import { nullReporter, type RunReporter } from '../../src/runner/reporter.js';
import { NO_STOP, type StopRequest } from '../../src/runner/stopRequest.js';
import type { AgentSession } from '../../src/session/agentSession.js';
import { createSessionDriver, type SessionDriver } from '../../src/session/sessionDriver.js';

/** The `default` account a run has without a global config; `probe` default: no usage data. */
export function implicitAccount(
  probe: () => Promise<UsageSnapshot | null> = () => Promise.resolve(null),
  limits: RunAccount['limits'] = { sessionMinLeft: 15, weeklyMinLeft: 5 },
): RunAccount {
  return { name: 'default', limits, env: null, probe };
}

export interface TestDriverOptions {
  repoRoot: string;
  clock: Clock;
  /** Drives task and merge sessions. */
  session: AgentSession;
  /** Default: `session`. */
  improveSession?: AgentSession;
  /** Default: the implicit account without usage data. */
  accounts?: readonly [RunAccount, ...RunAccount[]];
  burn?: boolean;
  usageStore?: UsageStore;
  /** Pass the runner's own reporter, stop and signal: the driver reports and stops with them. */
  reporter?: RunReporter;
  stop?: StopRequest;
  signal?: AbortSignal;
  /** Git for the HEAD check, e.g. with a test identity in its env. */
  run?: ProcessRunner;
}

/** A real session driver around fake sessions, for runner specs (DSD-12). */
export function createTestDriver(options: TestDriverOptions): SessionDriver {
  return createSessionDriver({
    repoRoot: options.repoRoot,
    accounts: options.accounts ?? [implicitAccount()],
    burn: options.burn ?? false,
    clock: options.clock,
    usageStore: options.usageStore ?? NO_USAGE_STORE,
    reporter: options.reporter ?? nullReporter,
    stop: options.stop ?? NO_STOP,
    signal: options.signal ?? new AbortController().signal,
    sessions: { task: options.session, improve: options.improveSession ?? options.session },
    ...(options.run === undefined ? {} : { run: options.run }),
  });
}
