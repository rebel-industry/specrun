import { posix } from 'node:path';
import type { Config } from '../config/configSchema.js';
import type { Git } from '../git/git.js';
import { writeIndex } from './syncIndex.js';

/**
 * IXD-12: a conflict in the generated index needs no judgement — the merged tree regenerates it.
 * Stages the regenerated index and, when nothing else conflicts, concludes the merge with the
 * message git prepared. Returns the conflicts left for the usual conflict handling.
 */
export async function resolveIndexConflict(
  cwd: string,
  config: Config,
  git: Pick<Git, 'addPaths' | 'concludeMerge'>,
  conflicts: readonly string[],
): Promise<string[]> {
  const indexFile = posix.normalize(config.indexFile.replaceAll('\\', '/'));
  if (!conflicts.includes(indexFile)) return [...conflicts];
  // Nothing left to index (no feature map, no ADRs): there is no generated text to pick.
  const written = writeIndex(cwd, config);
  if (written === null) return [...conflicts];
  await git.addPaths([indexFile]);
  const left = conflicts.filter((file) => file !== indexFile);
  if (left.length === 0) await git.concludeMerge();
  return left;
}
