import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import type { NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { FRESH_ENTRY } from '../events/taskState.js';
import type { Git } from '../git/git.js';
import { mergeConflictPrompt } from '../session/followUps.js';
import type { PromptParts } from '../session/buildPrompt.js';
import type { DriveResult, SessionDriver, Settle } from '../session/sessionDriver.js';
import { finalVerifySteps } from '../verify/verify.js';

export interface ConflictedMerge {
  /** The working tree with the merge in progress. */
  cwd: string;
  /** Ref being merged, as the user named it. */
  base: string;
  /** Branch it is merged into. */
  branch: string;
  conflicts: readonly string[];
  /** MRD-7: the projects of the specs merged; their checks go into the prompt. Null: every one. */
  projects: readonly string[] | null;
}

export interface ResolveMergeDeps {
  config: Config;
  driver: SessionDriver;
  git: Git;
  /** Where the session's events go; buffered while the merge is in progress (DSD-10). */
  log: (event: NewEvent) => SpecrunEvent;
}

/** DSD-11: every kind but `committed` leaves the merge aborted. */
export type ResolveMergeResult =
  | { kind: 'committed'; commit: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'stopped' }
  | { kind: 'weekly' }
  | { kind: 'interrupted' };

const MARKER = /^(<{7}|>{7})( |$)/m;

// The merge prompt carries none of a task prompt's parts.
const NO_PARTS: PromptParts = { protocol: 0, spec: 0, brief: 0, deps: 0 };

/**
 * A session resolves the conflicts of a merge left in progress; the runner then checks no
 * markers are left, stages everything and commits the merge (SRD-6). On any other end the merge
 * is aborted, so the tree is as it was before it.
 */
export async function resolveMerge(
  merge: ConflictedMerge,
  deps: ResolveMergeDeps,
): Promise<ResolveMergeResult> {
  const { config, git } = deps;
  const checks = finalVerifySteps(config, merge.projects).map((step) => step.command);
  let result: DriveResult<null>;
  try {
    result = await deps.driver.drive({
      scope: { kind: 'merge', conflicts: merge.conflicts },
      cwd: merge.cwd,
      model: config.models.strong,
      config: () => config,
      prompt: () => ({
        text: mergeConflictPrompt(merge.base, merge.branch, merge.conflicts, checks),
        parts: NO_PARTS,
      }),
      compactAt: null,
      entry: FRESH_ENTRY,
      log: deps.log,
      verifyCommands: checks,
      settle: () => settleMerge(merge, git),
    });
  } catch (error) {
    await git.abortMerge();
    throw error;
  }

  if (result.kind !== 'settled') {
    await git.abortMerge();
    return result.kind === 'failed'
      ? { kind: 'failed', reason: result.cause.reason }
      : { kind: result.kind };
  }
  await git.addAll();
  const commit = await git.commit({
    subject: `Merge ${merge.base} into ${merge.branch}`,
    body: `Conflicts resolved by a specrun session: ${merge.conflicts.join(', ')}`,
    trailers: config.commitTrailers,
  });
  return { kind: 'committed', commit };
}

async function settleMerge(merge: ConflictedMerge, git: Git): Promise<Settle<null>> {
  const marked = merge.conflicts.filter((file) => hasMarkers(join(merge.cwd, file)));
  if (marked.length > 0) {
    return { kind: 'fail', why: `conflict markers left in ${marked.join(', ')}` };
  }
  if (!(await git.mergeInProgress())) {
    return { kind: 'fail', why: 'the merge is no longer in progress' };
  }
  return { kind: 'done', value: null };
}

function hasMarkers(path: string): boolean {
  try {
    return MARKER.test(readFileSync(path, 'utf8'));
  } catch {
    // A conflict resolved by deleting the file leaves nothing to check.
    return false;
  }
}
