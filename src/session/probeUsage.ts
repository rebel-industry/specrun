import {
  query as sdkQuery,
  type Options,
  type Query,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { systemClock, type Clock } from '../limits/clock.js';
import { fromRateLimitEvent, fromUsageProbe, type UsageSnapshot } from '../limits/usage.js';

export const PROBE_TIMEOUT_MS = 15_000;
export const PING_MODEL = 'haiku';
export const PING_PROMPT = 'Reply with: ok';

export type ProbeUsageDeps = {
  query?: typeof sdkQuery;
  cwd: string;
  clock?: Clock;
  /** Per stage: the free probe and the ping each get this long. */
  timeoutMs?: number;
  /** Complete child env (e.g. an account token); left out to inherit `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
};

/** `timeout`: the CLI did not answer — a ping would hang the same way, so it is skipped. */
type Stage = { kind: 'snapshot'; snapshot: UsageSnapshot } | { kind: 'none' } | { kind: 'timeout' };

/**
 * Plan usage windows of an account. First the free probe; when it has no rate limits — a
 * `setup-token` token lacks the `user:profile` scope the usage endpoint needs — a one-word
 * request to the smallest model, read from the `rate_limit_event` its response carries.
 * Any failure or a timeout → null.
 */
export async function probeUsage(deps: ProbeUsageDeps): Promise<UsageSnapshot | null> {
  const free = await withTimeout(deps, (session) => freeProbe(deps, session));
  if (free.kind === 'snapshot') return free.snapshot;
  if (free.kind === 'timeout') return null;
  const ping = await withTimeout(deps, (session) => pingProbe(deps, session));
  return ping.kind === 'snapshot' ? ping.snapshot : null;
}

type OpenSession = { q: Query | null; stop: AbortSignal };

/** Runs one stage within the timeout and always closes its query. */
async function withTimeout(
  deps: ProbeUsageDeps,
  stage: (session: OpenSession) => Promise<UsageSnapshot | null>,
): Promise<Stage> {
  const clock = deps.clock ?? systemClock;
  const stop = new AbortController();
  const session: OpenSession = { q: null, stop: stop.signal };
  const timeout = clock
    .sleep(deps.timeoutMs ?? PROBE_TIMEOUT_MS, stop.signal)
    .then((): Stage => ({ kind: 'timeout' }))
    .catch((): Stage => ({ kind: 'none' }));
  const run = stage(session)
    .then((snapshot): Stage =>
      snapshot === null ? { kind: 'none' } : { kind: 'snapshot', snapshot },
    )
    .catch((): Stage => ({ kind: 'none' }));
  try {
    return await Promise.race([run, timeout]);
  } finally {
    stop.abort();
    try {
      session.q?.close();
    } catch {
      // Already closed.
    }
  }
}

/**
 * An idle streaming session asked for its usage once the control handshake is done (spike: $0).
 * Waits for `initializationResult()`, not the `system:init` message: since SDK 0.3.x an idle
 * session only sends that with the first prompt. Experimental SDK API.
 */
async function freeProbe(
  deps: ProbeUsageDeps,
  session: OpenSession,
): Promise<UsageSnapshot | null> {
  // The prompt stays open without sending anything until the probe is done.
  async function* idle(): AsyncGenerator<SDKUserMessage, void> {
    await new Promise<void>((resolve) =>
      session.stop.addEventListener('abort', () => resolve(), { once: true }),
    );
  }
  const q = (deps.query ?? sdkQuery)({ prompt: idle(), options: baseOptions(deps) });
  session.q = q;
  await q.initializationResult();
  const response = await q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
    skipBehaviors: true,
  });
  return fromUsageProbe(response, (deps.clock ?? systemClock).now());
}

/**
 * Costs a few tokens of the plan (or nothing when the account is limited: the request is
 * rejected, but the event still comes, then the SDK throws — the snapshot is already taken).
 */
async function pingProbe(
  deps: ProbeUsageDeps,
  session: OpenSession,
): Promise<UsageSnapshot | null> {
  const q = (deps.query ?? sdkQuery)({
    prompt: PING_PROMPT,
    options: { ...baseOptions(deps), model: PING_MODEL, maxTurns: 1 },
  });
  session.q = q;
  try {
    for await (const message of q) {
      if (message.type !== 'rate_limit_event') continue;
      return fromRateLimitEvent(message.rate_limit_info, (deps.clock ?? systemClock).now());
    }
  } catch {
    // Ended without an event (e.g. no subscription): no data.
  }
  return null;
}

function baseOptions(deps: ProbeUsageDeps): Options {
  return {
    cwd: deps.cwd,
    tools: [],
    settingSources: [],
    persistSession: false,
    ...(deps.env === undefined ? {} : { env: { ...deps.env } }),
  };
}
