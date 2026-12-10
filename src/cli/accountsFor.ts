import { resolveAccounts, type Account } from '../accounts/accounts.js';
import { accountEnv, type ChildEnv } from '../accounts/env.js';
import {
  prepareAccounts,
  type AccountSelection,
  type PreparedAccount,
} from '../accounts/prepare.js';
import {
  checkPinnedAccount,
  chooseSessionAccount,
  type SessionAccountDeps,
} from '../accounts/sessionAccount.js';
import { resolveToken, type TokenDeps } from '../accounts/token.js';
import type { Config } from '../config/configSchema.js';
import { loadGlobalConfig } from '../config/globalConfig.js';
import { SpecrunError } from '../errors.js';
import type { UsageSnapshot } from '../limits/usage.js';
import { createUsageStore } from '../limits/usageStore.js';
import { runCommand } from '../process/run.js';
import { probeUsage } from '../session/probeUsage.js';
import type { CliDeps } from './cliDeps.js';
import { stamped } from './stamped.js';

/**
 * MAD-15: resolves the tokens of the selected accounts once, before any work starts, and prints
 * the configuration warnings. A token error propagates and ends the command.
 */
export async function accountsFor(
  repoRoot: string,
  config: Config,
  selection: AccountSelection,
  deps: CliDeps,
): Promise<PreparedAccount[]> {
  const prepared = await prepareAccounts(
    { config, global: loadGlobalConfig({ homedir: deps.homedir }), selection },
    tokenDeps(repoRoot, deps),
  );
  for (const warning of prepared.warnings)
    deps.stderr(stamped(deps.now(), `warning: ${warning}\n`));
  return prepared.accounts;
}

/** Seams for tests: the token resolver and the usage probe. */
export interface SessionAccountSeams {
  resolveToken?: (account: Account, deps: TokenDeps) => Promise<string | null>;
  probe?: (input: { cwd: string; env: ChildEnv | null }) => Promise<UsageSnapshot | null>;
}

/**
 * The single account plan / review / conflict resolution launch `claude` with. Named: that one,
 * with a warning when it is low. Otherwise the first account in priority order with capacity,
 * judged on the usage store and probed only when that knows too little. Without configured
 * accounts there is nothing to choose and nothing is checked (MAD-6).
 */
export async function accountForSession(
  repoRoot: string,
  config: Config,
  name: string | undefined,
  deps: CliDeps,
  seams: SessionAccountSeams = {},
): Promise<PreparedAccount> {
  const global = loadGlobalConfig({ homedir: deps.homedir });
  if (global.accounts.length === 0) {
    return single(await accountsFor(repoRoot, config, { kind: 'priority' }, deps));
  }

  const resolved = resolveAccounts(config, global);
  for (const warning of resolved.warnings)
    deps.stderr(stamped(deps.now(), `warning: ${warning}\n`));
  const choice = sessionDeps(repoRoot, deps, seams);
  const pinned = name === undefined ? null : findAccount(resolved.accounts, name);
  // One account leaves no choice: like a named one, it starts with a warning when low.
  const only = resolved.accounts.length === 1 ? resolved.accounts[0] : undefined;
  const target = pinned ?? only;

  if (target !== undefined) {
    const checked = await checkPinnedAccount(target, choice);
    for (const warning of checked.warnings)
      deps.stderr(stamped(deps.now(), `warning: ${warning}\n`));
    return checked.account;
  }

  const chosen = await chooseSessionAccount(resolved.accounts, choice);
  for (const warning of chosen.warnings) deps.stderr(stamped(deps.now(), `warning: ${warning}\n`));
  if (chosen.skipped.length > 0) {
    const why = chosen.skipped.map((skip) => `${skip.name}: ${skip.why}`).join('; ');
    deps.stdout(stamped(deps.now(), `Using account ${chosen.account.name} — ${why}\n`));
  }
  return chosen.account;
}

function single(accounts: PreparedAccount[]): PreparedAccount {
  const [account] = accounts;
  if (account === undefined) throw new SpecrunError('account-unknown', 'no account');
  return account;
}

function findAccount(accounts: readonly Account[], name: string): Account {
  const found = accounts.find((account) => account.name === name);
  if (found !== undefined) return found;
  throw new SpecrunError('account-unknown', `unknown account "${name}"`, [
    `configured accounts: ${accounts.map((account) => account.name).join(', ')}`,
  ]);
}

function tokenDeps(repoRoot: string, deps: CliDeps): TokenDeps {
  return { env: deps.env, run: runCommand, platform: process.platform, cwd: repoRoot };
}

function sessionDeps(
  repoRoot: string,
  deps: CliDeps,
  seams: SessionAccountSeams,
): SessionAccountDeps {
  const tokens = tokenDeps(repoRoot, deps);
  const probe =
    seams.probe ??
    ((input) => probeUsage({ cwd: input.cwd, ...(input.env === null ? {} : { env: input.env }) }));
  return {
    store: createUsageStore({
      homedir: deps.homedir,
      now: deps.now,
      onWarning: (message) => deps.stderr(stamped(deps.now(), `warning: ${message}\n`)),
    }),
    resolveEnv: async (account) =>
      accountEnv(deps.env, await (seams.resolveToken ?? resolveToken)(account, tokens)),
    probe: (env) => probe({ cwd: repoRoot, env }),
    now: deps.now,
    onProbe: () => deps.stderr(stamped(deps.now(), 'Checking account usage…\n')),
  };
}
