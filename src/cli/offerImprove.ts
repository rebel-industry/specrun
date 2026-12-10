import { readArchivedHistories } from '../archive/history.js';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { mergedSpecs, offerDue } from '../improve/mergedSpecs.js';
import type { CliDeps } from './cliDeps.js';
import { runImprove, type ImproveOverrides } from './commands/improve.js';
import { askYes } from './prompter.js';
import { stamped } from './stamped.js';

export interface OfferInput {
  repoRoot: string;
  config: Config;
  /** Specs the command just archived; only the merged ones count as added (IMD-2). */
  archived: readonly string[];
}

/**
 * IMD-2 / IMD-5: after a command archived specs, asks to start an improve session once a
 * multiple of `improveEvery` merged specs was crossed. Never fails the command it follows.
 */
export async function offerImprove(
  input: OfferInput,
  deps: CliDeps,
  overrides: ImproveOverrides = {},
): Promise<void> {
  const { repoRoot, config, archived } = input;
  const every = config.improveEvery;
  if (!deps.interactive || every === null) return;

  const merged = mergedSpecs(readArchivedHistories(repoRoot, config));
  const added = merged.filter((h) => archived.includes(h.spec)).length;
  if (!offerDue({ after: merged.length, added, every })) return;

  deps.stdout(stamped(deps.now(), `${merged.length} specs merged.\n`));
  const yes = await askYes(deps, `Run specrun improve focused on the last ${every}?`);
  if (!yes) {
    deps.stdout(stamped(deps.now(), 'Later: specrun improve\n'));
    return;
  }
  try {
    // Claude's exit code is ignored: the close this follows has already succeeded.
    await runImprove({}, repoRoot, config, deps, overrides);
  } catch (error) {
    if (!(error instanceof SpecrunError)) throw error;
    deps.stderr(stamped(deps.now(), `warning: ${error.message}\n`));
  }
}
