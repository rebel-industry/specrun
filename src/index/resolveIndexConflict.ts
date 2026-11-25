import type { Config } from '../config/configSchema.js';
import { normalizeRepoPath } from '../config/projects.js';
import type { Git } from '../git/git.js';
import { indexPaths, writeIndexes } from './syncIndex.js';

/**
 * IXD-12 / MRD-8: a conflict in a generated index (root or project) needs no judgement — the
 * merged tree regenerates it. Stages only the regenerated indexes and, when nothing else
 * conflicts, concludes the merge with the message git prepared. Returns the conflicts left for
 * the usual conflict handling.
 */
export async function resolveIndexConflict(
  cwd: string,
  config: Config,
  git: Pick<Git, 'addPaths' | 'concludeMerge'>,
  conflicts: readonly string[],
): Promise<string[]> {
  const generatable = new Set(indexPaths(config));
  const isConflictedIndex = (file: string): boolean => generatable.has(normalizeRepoPath(file));
  if (!conflicts.some(isConflictedIndex)) return [...conflicts];

  const written = writeIndexes(cwd, config);
  // A conflicted index with nothing left to index has no generated text to pick: it stays.
  const regenerated = new Set(written.map((index) => normalizeRepoPath(index.path)));
  const resolved = conflicts.filter((file) => regenerated.has(normalizeRepoPath(file)));
  if (resolved.length === 0) return [...conflicts];
  // The merged tree may also change an index that did not conflict; it belongs in the merge too.
  const resolvedPaths = new Set(resolved.map(normalizeRepoPath));
  const alsoChanged = written
    .filter((index) => index.changed && !resolvedPaths.has(normalizeRepoPath(index.path)))
    .map((index) => index.path);
  const stage = [...resolved, ...alsoChanged];
  await git.addPaths(stage);
  const left = conflicts.filter((file) => !resolved.includes(file));
  if (left.length === 0) await git.concludeMerge();
  return left;
}
