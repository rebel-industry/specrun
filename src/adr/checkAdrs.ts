import type { Problem } from '../features/markdown.js';
import { adrProjects, type AdrFrontmatter } from './adrSchema.js';
import type { AdrDoc, AdrSet } from './loadAdrs.js';

export interface CheckAdrsInput {
  /** Names of active and archived specs (for the `specs` warning). */
  knownSpecs: string[];
  /** The configured specs folder, as named in the `specs` warning. */
  specsDir: string;
  /** MRD-9: the configured project names; absent or empty in single-map mode. */
  projects?: readonly string[];
}

type ValidAdr = AdrDoc & { frontmatter: AdrFrontmatter };

/**
 * IXD-8: the rules that span ADR files (lifecycle, references, spec names), on top of the
 * single-file problems of `loadAdrs`. Pure; ADRs with invalid frontmatter are only reported
 * by the loader.
 */
export function checkAdrs(set: AdrSet, input: CheckAdrsInput): Problem[] {
  const { knownSpecs, specsDir } = input;
  const projects = input.projects ?? [];
  const problems: Problem[] = [...set.problems];
  const error = (path: string, message: string): void =>
    void problems.push({ path, message, level: 'error' });
  const warning = (path: string, message: string): void =>
    void problems.push({ path, message, level: 'warning' });

  const valid = set.adrs.filter((adr): adr is ValidAdr => adr.frontmatter !== null);
  const statusById = new Map(valid.map((adr) => [adr.frontmatter.id, adr.frontmatter.status]));

  for (const { path, frontmatter: fm } of valid) {
    const target = fm.superseded_by;
    if (fm.status === 'superseded' && target === null) {
      error(path, 'superseded_by: required when status is superseded');
    }
    if (fm.status !== 'superseded' && target !== null) {
      error(path, `superseded_by: only allowed when status is superseded, not ${fm.status}`);
    }
    if (target !== null) {
      const targetStatus = statusById.get(target);
      if (target === fm.id) error(path, 'superseded_by: an ADR cannot supersede itself');
      else if (targetStatus === undefined) error(path, `superseded_by: unknown ADR "${target}"`);
      else if (targetStatus === 'rejected') {
        error(path, `superseded_by: ADR "${target}" is rejected`);
      }
    }
    if (fm.status === 'proposed' && fm.specs.length === 0) {
      error(path, 'specs: a proposed ADR names the spec that proposes it');
    }
    for (const spec of fm.specs) {
      if (!knownSpecs.includes(spec)) {
        warning(path, `specs: "${spec}" not found under ${specsDir}/ or its archive`);
      }
    }
    const tagged = adrProjects(fm);
    if (tagged.length > 0 && projects.length === 0) {
      error(path, 'projects: no projects are configured');
    } else {
      for (const name of tagged) {
        if (!projects.includes(name)) error(path, `projects: unknown project "${name}"`);
      }
    }
  }
  return problems;
}
