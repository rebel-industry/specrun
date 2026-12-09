/** VMD-5: a conflicted merge left in progress in `cwd`, handed to a resolver. */
export interface MergeConflict {
  /** The working tree with the merge in progress. */
  cwd: string;
  /** How messages name what is merged (the label of the merge). */
  branch: string;
  /** Branch it is merged into. */
  into: string;
  /** Files with conflict markers, relative to `cwd`; the resolver resolves only these. */
  conflicts: string[];
  /** The command that resumes after a fix by hand. */
  again: string;
  /** MRD-7: the commands of the checks the merged tree must pass. */
  checks: string[];
}

/** How a resolver ended; the verified merge checks a `resolved` merge itself. */
export type ResolverOutcome =
  | { kind: 'resolved' }
  | { kind: 'failed'; reason: string }
  | { kind: 'ended'; how: 'stopped' | 'weekly' | 'interrupted' };

/** VMD-5: resolves the conflicts of a merge; the verified merge commits it (SRD-6). */
export interface Resolver {
  /** Who resolves, as the merge commit body names it (e.g. `a specrun session`). */
  by: string;
  resolve(conflict: MergeConflict): Promise<ResolverOutcome>;
}
