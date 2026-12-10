import { relative } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { createGit } from '../git/git.js';
import type { ProcessRunner } from '../process/run.js';
import { listSpecs, loadSpec } from '../spec/loadSpec.js';
import type { CliDeps } from './cliDeps.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { askYes } from './prompter.js';
import { stamped } from './stamped.js';

export interface ReviewWorkspaces {
  repoRoot: string;
  config: Config;
  /** Archived ones live in the main checkout, which is always looked at. */
  specs: readonly string[];
  run: ProcessRunner;
}

export function workspaceName(repoRoot: string, path: string): string {
  return relative(repoRoot, path) || 'the main checkout';
}

/** The main checkout and the specs' worktrees that have uncommitted changes. */
export async function dirtyWorkspaces(input: ReviewWorkspaces): Promise<string[]> {
  const { repoRoot, config, specs } = input;
  const paths = new Set([
    repoRoot,
    ...specs.map((name) => specWorkspace({ repoRoot, config }, name).path),
  ]);
  const found: string[] = [];
  for (const path of paths) {
    if (!(await createGit(path, input.run).isClean())) found.push(path);
  }
  return found;
}

/** Load errors of the Spec workspaces — a review can leave a tasks.yaml the next run rejects. */
function specProblems({ repoRoot, config, specs }: ReviewWorkspaces): string[] {
  const listed = listSpecs(repoRoot, config);
  const problems: string[] = [];
  for (const name of specs) {
    const files = specWorkspace({ repoRoot, config }, name);
    if (files.worktree === null && !listed.includes(name)) continue;
    try {
      loadSpec(files.path, config, name);
    } catch (error) {
      if (!(error instanceof SpecrunError)) throw error;
      problems.push(error.message);
    }
  }
  return problems;
}

export type CommitOutcome =
  { kind: 'clean' } | { kind: 'invalid' } | { kind: 'declined'; path: string };

/** Offers to commit what a review changed; workspaces dirty before it stay the user's own. */
export async function offerReviewCommit(
  input: ReviewWorkspaces,
  dirtyBefore: readonly string[],
  deps: CliDeps,
): Promise<CommitOutcome> {
  const { repoRoot, config, specs } = input;
  const problems = specProblems(input);
  if (problems.length > 0) {
    deps.stdout(
      stamped(
        deps.now(),
        `Not committing: the review left an invalid spec — fix it, then commit and run again.\n` +
          `${problems.join('\n')}\n`,
      ),
    );
    return { kind: 'invalid' };
  }
  for (const path of await dirtyWorkspaces(input)) {
    if (dirtyBefore.includes(path)) continue;
    const question = `Commit the review changes in ${workspaceName(repoRoot, path)}?`;
    if (!(await askYes(deps, question))) return { kind: 'declined', path };
    const git = createGit(path, input.run);
    await git.addAll();
    const scope = specs.length === 1 ? (specs[0] ?? 'specs') : 'specs';
    await git.commit({
      subject: `docs(${scope}): review deviations`,
      body: '',
      trailers: config.commitTrailers,
    });
  }
  return { kind: 'clean' };
}
