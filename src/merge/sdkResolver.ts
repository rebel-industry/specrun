import type { Config } from '../config/configSchema.js';
import type { NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { FRESH_ENTRY } from '../events/taskState.js';
import type { PromptParts } from '../session/buildPrompt.js';
import { mergeConflictPrompt } from '../session/followUps.js';
import type { DriveScope, SessionDriver } from '../session/sessionDriver.js';
import type { MergeConflict, Resolver, ResolverOutcome } from './resolver.js';

export interface SdkResolverDeps {
  driver: SessionDriver;
  config: Config;
  /** Where the session's events go; buffered while the merge is in progress (DSD-10). */
  log: (event: NewEvent) => SpecrunEvent;
}

type MergeScope = Extract<DriveScope, { kind: 'merge' }>;

// The merge prompt carries none of a task prompt's parts.
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };

/**
 * VMD-8: an unattended specrun session resolves the conflicts. Its closing `complete_task` is
 * accepted as it is: the verified merge checks the markers and commits the merge (VMD-5).
 */
export function createSdkResolver(deps: SdkResolverDeps): Resolver {
  return {
    by: 'a specrun session',
    resolve: (conflict) => resolveWithSession(conflict, deps),
  };
}

async function resolveWithSession(
  conflict: MergeConflict,
  deps: SdkResolverDeps,
): Promise<ResolverOutcome> {
  const { config, driver } = deps;
  const result = await driver.drive<null, MergeScope>({
    scope: { kind: 'merge', conflicts: conflict.conflicts },
    cwd: conflict.cwd,
    model: config.models.strong,
    config: () => config,
    prompt: () => ({
      text: mergeConflictPrompt(
        conflict.branch,
        conflict.into,
        conflict.conflicts,
        conflict.checks,
      ),
      parts: NO_PARTS,
    }),
    compactAt: null,
    entry: FRESH_ENTRY,
    log: deps.log,
    verifyCommands: conflict.checks,
    settle: () => Promise.resolve({ kind: 'done', value: null }),
  });
  switch (result.kind) {
    case 'settled':
      return { kind: 'resolved' };
    case 'failed':
      return { kind: 'failed', reason: result.cause.reason };
    default:
      return { kind: 'ended', how: result.kind };
  }
}
