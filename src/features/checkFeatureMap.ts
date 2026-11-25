import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { NO_PROJECTS_CONFIGURED } from '../spec/loadSpec.js';
import { parseFeatureRef } from './featureRef.js';
import { nodeIdOf, OPTIONAL_SECTIONS, REQUIRED_SECTIONS } from './featureSchema.js';
import { FEATURE_MAP_FILE, type FeatureMap, type Problem } from './loadFeatureMap.js';

/** The `features` of one task of an active spec. */
export interface SpecTaskFeatures {
  spec: string;
  task: string;
  features: string[];
}

/** Feature ids of every project with a feature map, by project name; `[]` for one without. */
export type ProjectFeatureIds = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Which map is checked (MRD-3). `single`: the root `featuresDir`, qualified ids are errors.
 * `project`: one project's map; qualified ids resolve against `projectIds`, which holds every
 * configured project (an empty set for a project without a map). Task features are checked only
 * when qualified with this project — the rest is `checkUnmappedTaskFeatures`' job.
 */
export type FeatureMapScope =
  | { kind: 'single' }
  | { kind: 'project'; project: string; featuresDir: string; projectIds: ProjectFeatureIds };

export interface CheckFeatureMapInput {
  repoRoot: string;
  config: Config;
  specTaskFeatures: SpecTaskFeatures[];
  /** Names of active and archived specs (for the `specs` warning). */
  knownSpecs: string[];
  /** Ids of the repo's ADRs (for `adrs:`); empty when the repo has no ADRs. */
  adrIds: string[];
  /** Default `{ kind: 'single' }`. */
  scope?: FeatureMapScope;
}

const MIN_CAPABILITIES = 3;
const MIN_KEYWORDS = 3;
const MAX_KEYWORDS = 8;

/** FMD-6: errors and warnings of a loaded feature map; pure, the caller reads the repo's specs. */
export function checkFeatureMap(map: FeatureMap, input: CheckFeatureMapInput): Problem[] {
  const { repoRoot, config, specTaskFeatures, knownSpecs, adrIds } = input;
  const scope = input.scope ?? { kind: 'single' };
  const featuresDir = (scope.kind === 'project' ? scope.featuresDir : config.featuresDir)
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const problems: Problem[] = [...map.problems];
  const error = (path: string, message: string): void =>
    void problems.push({ path, message, level: 'error' });
  const warning = (path: string, message: string): void =>
    void problems.push({ path, message, level: 'warning' });

  const ids = new Set(map.docs.map((doc) => doc.idFromPath));

  const readmePath = map.readme?.path ?? `${featuresDir}/${FEATURE_MAP_FILE}`;
  if (map.readme === null) {
    error(readmePath, 'feature map README is missing');
  } else {
    if (map.readme.mermaidBlocks !== 1) {
      error(
        readmePath,
        `expected exactly one mermaid block, found ${String(map.readme.mermaidBlocks)}`,
      );
    }
    const rowIds = new Set(map.readme.rows.map((row) => row.id));
    for (const row of map.readme.rows) {
      if (!ids.has(row.id)) error(readmePath, `index row "${row.id}" has no feature doc`);
    }
    for (const doc of map.docs) {
      if (!rowIds.has(doc.idFromPath)) {
        error(doc.path, `feature "${doc.idFromPath}" has no row in the index`);
      }
    }
    const nodes = new Set(map.readme.nodes);
    const featureNodes = new Map<string, string>();
    for (const doc of map.docs) {
      const node = nodeIdOf(doc.idFromPath);
      const other = featureNodes.get(node);
      if (other !== undefined) {
        error(doc.path, `node id "${node}" collides with feature "${other}"`);
      } else featureNodes.set(node, doc.idFromPath);
      if (!nodes.has(node)) error(doc.path, `feature has no node "${node}" in the mermaid graph`);
    }
    for (const node of map.readme.nodes) {
      if (!featureNodes.has(node)) error(readmePath, `mermaid node "${node}" has no feature doc`);
    }
  }

  for (const doc of map.docs) {
    const fm = doc.frontmatter;
    if (fm !== null) {
      if (fm.id !== doc.idFromPath) {
        error(doc.path, `frontmatter id "${fm.id}" does not match the path "${doc.idFromPath}"`);
      }
      for (const dep of fm.depends_on) {
        const problem = referenceProblem(dep, ids, scope);
        if (problem !== null) error(doc.path, `depends_on: ${problem}`);
      }
      for (const [key, paths] of [
        ['code', fm.code],
        ['tests', fm.tests],
      ] as const) {
        for (const path of paths) {
          if (!existsSync(join(repoRoot, path)))
            error(doc.path, `${key}: "${path}" does not exist`);
        }
      }
      for (const spec of fm.specs) {
        if (!knownSpecs.includes(spec)) {
          warning(doc.path, `specs: "${spec}" not found under ${config.specsDir}/ or its archive`);
        }
      }
      for (const adr of fm.adrs) {
        if (!adrIds.includes(adr)) error(doc.path, `adrs: unknown ADR "${adr}"`);
      }
      // Keywords are never an error, so maps written before IXD-7 keep passing.
      if (fm.keywords === undefined || fm.keywords.length === 0) {
        warning(doc.path, `no keywords (expected ${String(MIN_KEYWORDS)}–${String(MAX_KEYWORDS)})`);
      } else if (fm.keywords.length < MIN_KEYWORDS || fm.keywords.length > MAX_KEYWORDS) {
        warning(
          doc.path,
          `${String(fm.keywords.length)} keywords, expected ${String(MIN_KEYWORDS)}–${String(MAX_KEYWORDS)}`,
        );
      }
    }
    for (const section of REQUIRED_SECTIONS) {
      if (!doc.sections.includes(section)) error(doc.path, `missing section "## ${section}"`);
    }
    const order: readonly string[] = [...REQUIRED_SECTIONS, ...OPTIONAL_SECTIONS];
    const known = doc.sections.filter((s) => order.includes(s));
    const sorted = [...known].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    if (known.some((s, i) => s !== sorted[i])) {
      error(doc.path, `sections out of order, expected: ${order.map((s) => `## ${s}`).join(', ')}`);
    }
    // No upper bound: a cap made agents merge bullets instead of splitting features.
    if (doc.capabilities < MIN_CAPABILITIES) {
      warning(
        doc.path,
        `${String(doc.capabilities)} capabilities, expected at least ${String(MIN_CAPABILITIES)}`,
      );
    }
  }

  for (const { spec, task, features } of specTaskFeatures) {
    for (const feature of features) {
      const ref = parseFeatureRef(feature);
      if (scope.kind === 'project' && ref?.project !== scope.project) continue;
      const problem =
        ref === null ? unknownFeature(feature) : referenceProblem(feature, ids, scope);
      if (problem !== null)
        error(`${config.specsDir}/${spec}/tasks.yaml`, `task ${task}: ${problem}`);
    }
  }
  return problems;
}

function unknownFeature(reference: string): string {
  return `unknown feature "${reference}"`;
}

/** MRD-3: why `reference` does not resolve from a map with `ids`; null when it does. */
function referenceProblem(
  reference: string,
  ids: ReadonlySet<string>,
  scope: FeatureMapScope,
): string | null {
  const ref = parseFeatureRef(reference);
  if (ref === null) return unknownFeature(reference);
  if (ref.project === null) return ids.has(ref.id) ? null : unknownFeature(reference);
  if (scope.kind === 'single') {
    return `feature "${reference}" is qualified, but ${NO_PROJECTS_CONFIGURED}`;
  }
  const target = ref.project === scope.project ? ids : scope.projectIds.get(ref.project);
  if (target === undefined) return `unknown project "${ref.project}" in "${reference}"`;
  return target.has(ref.id) ? null : unknownFeature(reference);
}

export interface UnmappedTaskFeaturesInput {
  specsDir: string;
  specTaskFeatures: SpecTaskFeatures[];
  /** Every configured project in config order. */
  projects: string[];
  /** Projects whose feature map was loaded; their references are left to their map's check. */
  mappedProjects: ReadonlySet<string>;
}

/**
 * MRD-3 in project mode: task features no project map checks — unqualified ones, unknown
 * project prefixes and references into a project without a feature map.
 */
export function checkUnmappedTaskFeatures(input: UnmappedTaskFeaturesInput): Problem[] {
  const problems: Problem[] = [];
  for (const { spec, task, features } of input.specTaskFeatures) {
    const path = `${input.specsDir}/${spec}/tasks.yaml`;
    for (const feature of features) {
      const message = unmappedFeatureProblem(feature, input);
      if (message !== null)
        problems.push({ path, message: `task ${task}: ${message}`, level: 'error' });
    }
  }
  return problems;
}

function unmappedFeatureProblem(feature: string, input: UnmappedTaskFeaturesInput): string | null {
  const ref = parseFeatureRef(feature);
  if (ref === null) return unknownFeature(feature);
  if (ref.project === null) {
    return `feature "${feature}" must be qualified as <project>:<area>/<name>`;
  }
  if (!input.projects.includes(ref.project)) {
    return `unknown project "${ref.project}" in "${feature}"`;
  }
  return input.mappedProjects.has(ref.project) ? null : unknownFeature(feature);
}
