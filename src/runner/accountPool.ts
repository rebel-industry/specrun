import type { PreparedAccount } from '../accounts/prepare.js';
import type { NewEvent, SpecrunEvent } from '../events/eventSchema.js';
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
import type { UsageStore } from '../limits/usageStore.js';
import type { RunReporter, WaitingUpdate } from './reporter.js';
import type { StopRequest } from './stopRequest.js';

/** An account the run may use, with its own usage probe. */
export type RunAccount = PreparedAccount & { probe: () => Promise<UsageSnapshot | null> };

export interface AccountPoolDeps {
  /** In priority order (MAD-4). */
  accounts: readonly [RunAccount, ...RunAccount[]];
  /** MAD-7 / MAD-10: move past an account that only has to wait. */
  burn: boolean;
  clock: Clock;
  usageStore: UsageStore;
  reporter: RunReporter;
  stop: StopRequest;
  /** Aborts a wait: the wait rejects. */
  signal: AbortSignal;
  append: (event: NewEvent) => SpecrunEvent;
}

/** `go`: the account to run the segment on; `stop`: every account is weekly-low. */
export type PauseResult = RunAccount | 'stop' | 'stopped';
/** What follows a limit hit: resume the session, every account weekly-low, or a stop request. */
export type LimitHitResult = 'resume' | 'stop' | 'stopped';
export type WaitResult = 'waited' | 'stopped';

/**
 * Account choice, usage probes, limit waits and account switches of a run. `task` is the task
 * the events belong to; `null` for work outside a task: its waits carry no task and its
 * switches are not logged.
 */
export interface AccountPool {
  /** SRD-10 / MAD-9: before each segment; `current` stays while it can go. */
  pauseCheck: (task: string | null, current: string | null) => Promise<PauseResult>;
  /** A usage snapshot seen during a segment on `account`. */
  recordSnapshot: (account: string, snapshot: UsageSnapshot) => void;
  /** Blocks `account` until its reset and waits when no account can go. */
  limitHit: (
    task: string | null,
    account: string,
    resetsAt: Date | null,
  ) => Promise<LimitHitResult>;
  /** MAD-12: records a switch when `account` is not the one of the segment before. */
  switchTo: (task: string | null, account: RunAccount) => void;
  /** Waits until `until`; a stop request ends the wait, an abort rejects it. */
  wait: (
    task: string | null,
    account: string,
    reason: WaitingUpdate['reason'],
    until: Date,
  ) => Promise<WaitResult>;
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

export function createAccountPool(deps: AccountPoolDeps): AccountPool {
  const { accounts, burn, clock, usageStore, reporter, stop, signal, append } = deps;
  const single = accounts.length === 1;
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

  const wait: AccountPool['wait'] = async (task, account, reason, until) => {
    // Nothing runs while waiting, so a stop request ends the wait instead of outlasting it.
    if (stop.requested) return 'stopped';
    append({
      t: 'limit.wait',
      ...(task === null ? {} : { task }),
      account,
      reason,
      until: until.toISOString(),
    });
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
    task: string | null,
    choice: Extract<AccountChoice, { action: 'wait' }>,
  ): Promise<WaitResult> => {
    const waited = await wait(task, choice.account, choice.reason, choice.until);
    if (waited === 'waited') {
      snapshots.delete(choice.account);
      blockedUntil.delete(choice.account);
    }
    return waited;
  };

  return {
    wait,
    pauseCheck: async (task, current) => {
      for (;;) {
        for (const account of accounts) await refreshUsage(account);
        const choice = choose(current);
        if (choice.action === 'go') return accountNamed(choice.account);
        if (choice.action === 'stop') return 'stop';
        if ((await waitFor(task, choice)) === 'stopped') return 'stopped';
      }
    },
    recordSnapshot: (account, snapshot) => {
      snapshots.set(account, snapshot);
      usageStore.recordSnapshot(account, snapshot);
      append(snapshotEvent(snapshot, account));
    },
    limitHit: async (task, account, resetsAt) => {
      const now = clock.now();
      const until =
        resetsAt === null
          ? limitHitTarget(snapshots.get(account) ?? null, now)
          : waitTarget(resetsAt, now);
      blockedUntil.set(account, until);
      usageStore.recordBlock(account, until);
      // MAD-10: decided on what is known — no probe right after a limit hit.
      const choice = choose(account);
      if (choice.action === 'stop') return 'stop';
      if (choice.action === 'wait' && (await waitFor(task, choice)) === 'stopped') {
        return 'stopped';
      }
      return 'resume';
    },
    switchTo: (task, account) => {
      if (account.name !== lastAccount && task !== null) {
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
    },
  };
}
