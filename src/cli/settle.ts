import {
  counted,
  needsReview,
  notClosingLine,
  remainingWork,
  reviewParts,
  unfinishedCount,
  type RemainingWork,
} from '../archive/remainingWork.js';
import type { CliDeps } from './cliDeps.js';
import { specWorkspace } from '../workspace/specWorkspace.js';
import { askYes } from './prompter.js';
import {
  dirtyWorkspaces,
  offerReviewCommit,
  workspaceName,
  type ReviewWorkspaces,
} from './reviewCommit.js';
import { stamped } from './stamped.js';

export interface SettleInput extends ReviewWorkspaces {
  /** Runs the open tasks; resolves to whether every task is done then. */
  rerun: (options: { retryBlocked: boolean }) => Promise<boolean>;
  /** Starts the review; resolves when Claude exits, null when it found nothing to review. */
  review: () => Promise<number | null>;
  /** Asked with the counts of what is left to review. */
  reviewQuestion: string;
}

function runQuestion(works: readonly RemainingWork[], retryBlocked: boolean): string {
  const open = unfinishedCount(works);
  if (!retryBlocked) return `Run the ${counted(open, 'unfinished task')}?`;
  const blocked = works
    .flatMap((work) => work.unfinished)
    .filter((task) => task.status === 'blocked').length;
  return `Retry the ${counted(blocked, 'blocked task')}?`;
}

/**
 * SRD-46: offers runs and reviews until the specs have no unfinished task and nothing to review —
 * the state is read again after each, as a review adds tasks and a run adds deviations. False when
 * the user declined or a run left tasks open, after saying what is missing.
 */
export async function settle(input: SettleInput, deps: CliDeps): Promise<boolean> {
  const { repoRoot, config, specs } = input;
  const read = (): RemainingWork[] =>
    specs.map((name) =>
      remainingWork(specWorkspace({ repoRoot, config }, name).path, config, name),
    );
  const stop = (): false => {
    const lines = read()
      .map(notClosingLine)
      .filter((line) => line !== null);
    if (lines.length > 0) deps.stdout(stamped(deps.now(), `${lines.join('\n')}\n`));
    return false;
  };

  for (;;) {
    const works = read();
    if (unfinishedCount(works) > 0) {
      const open = works.filter((work) => work.unfinished.length > 0);
      const retryBlocked = open.every((work) => work.retryBlocked);
      if (!(await askYes(deps, runQuestion(open, retryBlocked)))) return stop();
      if (!(await input.rerun({ retryBlocked }))) return stop();
      continue;
    }
    if (!works.some(needsReview)) return true;

    const question = `${input.reviewQuestion} (${reviewParts(works).join(', ')})`;
    if (!(await askYes(deps, question))) return stop();
    const dirtyBefore = await dirtyWorkspaces(input);
    // Null while something is left would offer the same review forever.
    if ((await input.review()) === null) return stop();
    const committed = await offerReviewCommit(input, dirtyBefore, deps);
    if (committed.kind === 'invalid') return false;
    if (committed.kind === 'declined') {
      const where = workspaceName(repoRoot, committed.path);
      deps.stdout(stamped(deps.now(), `Not closing: ${where} has uncommitted changes.\n`));
      return false;
    }
  }
}
