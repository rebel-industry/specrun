import { SpecrunError } from '../errors.js';
import { describeVerdict } from '../limits/describeUsage.js';
import { judge, needsProbe, type AccountUsage, type AccountVerdict } from '../limits/policy.js';
import type { UsageSnapshot } from '../limits/usage.js';
import type { StoredUsage, UsageStore } from '../limits/usageStore.js';
import type { Account } from './accounts.js';
import type { ChildEnv } from './env.js';
import type { PreparedAccount } from './prepare.js';

export interface SessionAccountDeps {
  store: UsageStore;
  /** The account's child env; throws `SpecrunError('account-token')` when its token fails. */
  resolveEnv: (account: Account) => Promise<ChildEnv | null>;
  probe: (env: ChildEnv | null) => Promise<UsageSnapshot | null>;
  now: () => Date;
  /** Before the first probe: probing can take seconds, the user should know why it waits. */
  onProbe: () => void;
}

/** An account passed over, with why, e.g. `week 2% left (resets in 2d 4h)`. */
export type SkippedAccount = { name: string; why: string };

export type SessionAccount = {
  account: PreparedAccount;
  /** Accounts before it in priority order that could not work. */
  skipped: SkippedAccount[];
  warnings: string[];
};

type Assessment =
  | { kind: 'go'; account: PreparedAccount }
  | { kind: 'low'; why: string; env: ChildEnv | null | undefined }
  | { kind: 'token-error'; error: SpecrunError };

/**
 * The account an interactive session (plan, review, conflict resolution) starts on: the first
 * one in priority order that can work. Unlike a run it never waits — a person is at the
 * terminal — so an account with a low 5-hour window is passed over like with `--burn`.
 */
export async function chooseSessionAccount(
  accounts: readonly Account[],
  deps: SessionAccountDeps,
): Promise<SessionAccount> {
  const assess = assessor(deps);
  const skipped: SkippedAccount[] = [];
  const warnings: string[] = [];
  for (const account of accounts) {
    const assessment = await assess(account, warnings);
    if (assessment.kind === 'go') return { account: assessment.account, skipped, warnings };
    const why =
      assessment.kind === 'low' ? assessment.why : `token error: ${assessment.error.message}`;
    skipped.push({ name: account.name, why });
  }
  throw new SpecrunError('account-none', 'no account has capacity', [
    ...skipped.map(({ name, why }) => `${name}: ${why}`),
    'use --account <name> to start anyway',
  ]);
}

/** `--account`: the user's choice wins; a low account only gets a warning. */
export async function checkPinnedAccount(
  account: Account,
  deps: SessionAccountDeps,
): Promise<{ account: PreparedAccount; warnings: string[] }> {
  const warnings: string[] = [];
  const assessment = await assessor(deps)(account, warnings);
  switch (assessment.kind) {
    case 'go':
      return { account: assessment.account, warnings };
    case 'token-error':
      throw assessment.error;
    case 'low': {
      const env = assessment.env === undefined ? await deps.resolveEnv(account) : assessment.env;
      warnings.push(`account ${account.name}: ${assessment.why}`);
      return { account: prepared(account, env), warnings };
    }
  }
}

function prepared(account: Account, env: ChildEnv | null): PreparedAccount {
  return { name: account.name, limits: account.limits, env };
}

function assessor(
  deps: SessionAccountDeps,
): (account: Account, warnings: string[]) => Promise<Assessment> {
  // Read once: every account is judged on the same picture.
  const stored = deps.store.read();
  let probed = false;

  return async (account, warnings) => {
    const known: StoredUsage = stored.get(account.name) ?? { snapshot: null, blockedUntil: null };
    const usage: AccountUsage = { name: account.name, limits: account.limits, ...known };
    const now = deps.now();
    const blocked = known.blockedUntil !== null && known.blockedUntil > now;

    // Known to be out (blocked, or a reading still valid): no token, no probe needed.
    if (blocked || !needsProbe(known.snapshot, account.limits, now)) {
      const verdict = judge(usage, now);
      if (verdict.action !== 'go') return low(usage, verdict, now, undefined);
    }

    let env: ChildEnv | null;
    try {
      env = await deps.resolveEnv(account);
    } catch (error) {
      if (error instanceof SpecrunError && error.code === 'account-token') {
        return { kind: 'token-error', error };
      }
      throw error;
    }

    if (needsProbe(known.snapshot, account.limits, now)) {
      if (!probed) deps.onProbe();
      probed = true;
      const snapshot = await deps.probe(env).catch(() => null);
      if (snapshot === null) {
        // As in a run: missing usage data never stops the work.
        warnings.push(`usage probe failed for ${account.name} — starting without limit data`);
        return { kind: 'go', account: prepared(account, env) };
      }
      deps.store.recordSnapshot(account.name, snapshot);
      usage.snapshot = snapshot;
    }

    const verdict = judge(usage, deps.now());
    if (verdict.action === 'go') return { kind: 'go', account: prepared(account, env) };
    return low(usage, verdict, deps.now(), env);
  };
}

function low(
  usage: AccountUsage,
  verdict: Exclude<AccountVerdict, { action: 'go' }>,
  now: Date,
  env: ChildEnv | null | undefined,
): Assessment {
  return { kind: 'low', why: describeVerdict(usage, verdict, now) ?? verdict.action, env };
}
