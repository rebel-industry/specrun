import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { loadAdrs } from './loadAdrs.js';

/**
 * Sorted ids of the ADRs read from `root` that are still `proposed` and belong to one of `specs`
 * (IXD-6: the ADR's `specs:` lists it). ADRs with invalid frontmatter are ignored; `[]` without
 * `adrDir`.
 */
export function proposedAdrsOf(root: string, config: Config, specs: string[]): string[] {
  const set = loadAdrs(root, config);
  if (set === null) return [];
  return set.adrs
    .flatMap((adr) => {
      const { frontmatter } = adr;
      if (frontmatter === null || frontmatter.status !== 'proposed') return [];
      return frontmatter.specs.some((spec) => specs.includes(spec)) ? [frontmatter.id] : [];
    })
    .sort();
}

export interface ProposedBySpec {
  spec: string;
  ids: string[];
}

const adrCount = (n: number): string => `${n} ${n === 1 ? 'ADR' : 'ADRs'}`;

/** Every id once, sorted. */
export function uniqueIds(found: ProposedBySpec[]): string[] {
  return [...new Set(found.flatMap((entry) => entry.ids))].sort();
}

/**
 * IXD-14: refuses a close while an ADR of the closed specs is proposed, unless `force`. Returns
 * the proposed ids (for the warning of a forced close).
 */
export function refuseProposedAdrs(found: ProposedBySpec[], force: boolean): string[] {
  const withIds = found.filter((entry) => entry.ids.length > 0);
  const ids = uniqueIds(withIds);
  if (ids.length === 0 || force) return ids;
  const specs = withIds.map((entry) => entry.spec);
  const detail =
    withIds.length === 1
      ? ids.join(', ')
      : withIds.map((entry) => `${entry.spec}: ${entry.ids.join(', ')}`).join('; ');
  throw new SpecrunError(
    'spec-invalid',
    `Cannot close ${specs.join(', ')}: ${adrCount(ids.length)} still proposed (${detail}).`,
    [`Run \`specrun review ${specs.join(' ')}\` first, or close with --force.`],
  );
}

/** The warning line of a close with --force; null when nothing was proposed. */
export function proposedAdrsWarning(ids: string[]): string | null {
  if (ids.length === 0) return null;
  return `warning: closing with ${adrCount(ids.length)} still proposed (${ids.join(', ')})`;
}
