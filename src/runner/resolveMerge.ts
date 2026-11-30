import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { PreparedAccount } from '../accounts/prepare.js';
import type { Config } from '../config/configSchema.js';
import type { Git } from '../git/git.js';
import { mergeConflictPrompt } from '../session/followUps.js';
import type { AgentSession } from '../session/agentSession.js';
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
  repoRoot: string;
  config: Config;
  session: AgentSession;
  account: Pick<PreparedAccount, 'env'>;
  git: Git;
  signal: AbortSignal;
}

export type ResolveMergeResult = { ok: true; commit: string } | { ok: false; reason: string };

const MARKER = /^(<{7}|>{7})( |$)/m;

/**
 * A session resolves the conflicts of a merge left in progress; the runner then checks no
 * markers are left, stages everything and commits the merge (SRD-6). On failure the merge is
 * aborted, so the tree is as it was before it.
 */
export async function resolveMerge(
  merge: ConflictedMerge,
  deps: ResolveMergeDeps,
): Promise<ResolveMergeResult> {
  const { config, git } = deps;
  const checks = finalVerifySteps(config, merge.projects).map((step) => step.command);
  const result = await deps.session.run(
    {
      prompt: mergeConflictPrompt(merge.base, merge.branch, merge.conflicts, checks),
      cwd: merge.cwd,
      model: config.models.strong,
      maxTurns: config.maxTurns,
      resumeSessionId: null,
      previous: null,
      transcriptFile: (id) =>
        join(config.transcriptsDir, basename(deps.repoRoot), 'all', 'merge', `${id}.jsonl.gz`),
      signal: deps.signal,
      env: deps.account.env,
      compaction: null,
    },
    {},
  );
  const fail = async (reason: string): Promise<ResolveMergeResult> => {
    await git.abortMerge();
    return { ok: false, reason };
  };

  if (result.outcome !== 'completed') {
    const why =
      result.toolCall?.tool === 'block_task'
        ? result.toolCall.reason
        : (result.error ?? `the session ended with outcome ${result.outcome}`);
    return fail(why);
  }
  const marked = merge.conflicts.filter((file) => hasMarkers(join(merge.cwd, file)));
  if (marked.length > 0) return fail(`conflict markers left in ${marked.join(', ')}`);
  if (!(await git.mergeInProgress())) return fail('the merge is no longer in progress');

  await git.addAll();
  const commit = await git.commit({
    subject: `Merge ${merge.base} into ${merge.branch}`,
    body: `Conflicts resolved by a specrun session: ${merge.conflicts.join(', ')}`,
    trailers: config.commitTrailers,
  });
  return { ok: true, commit };
}

function hasMarkers(path: string): boolean {
  try {
    return MARKER.test(readFileSync(path, 'utf8'));
  } catch {
    // A conflict resolved by deleting the file leaves nothing to check.
    return false;
  }
}
