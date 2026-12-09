import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { checkAdrs } from '../adr/checkAdrs.js';
import { loadAdrs, type AdrSet } from '../adr/loadAdrs.js';
import { archiveRoot } from '../archive/history.js';
import type { Config } from '../config/configSchema.js';
import {
  isProjectMode,
  normalizeRepoPath,
  resolveProjects,
  type ResolvedProject,
} from '../config/projects.js';
import {
  checkFeatureMap,
  checkUnmappedTaskFeatures,
  type SpecTaskFeatures,
} from '../features/checkFeatureMap.js';
import {
  FEATURE_MAP_FILE,
  loadFeatureMap,
  loadFeatureMapAt,
  type FeatureMap,
} from '../features/loadFeatureMap.js';
import type { Problem } from '../features/markdown.js';
import { generateIndex, generateIndexes, type GeneratedIndex } from '../index/syncIndex.js';
import { listSpecs, loadSpec } from '../spec/loadSpec.js';
import { specWorkspace } from '../workspace/specWorkspace.js';

/** One check inside a group: `features`, `index` or unnamed (ADRs, root index). */
export type CheckPart =
  | { name: string | null; status: 'checked'; problems: Problem[] }
  | { name: string | null; status: 'skipped'; note: string };

/**
 * MRD-14: one line of the project-mode output. `project` groups come in config order, then
 * `repo` (only when it has problems), `adrs` and the root `index`.
 */
export interface CheckGroup {
  kind: 'project' | 'repo' | 'adrs' | 'index';
  label: string;
  parts: CheckPart[];
}

interface RepoCheckTotals {
  /** Every problem, in group order in project mode. */
  problems: Problem[];
  /** Feature docs in the map (all maps in project mode). */
  features: number;
  /** ADR files in `adrDir`. */
  adrs: number;
}

/** Single-map mode keeps today's shape; project mode adds the groups (MRD-14). */
export type RepoCheckResult =
  (RepoCheckTotals & { groups?: undefined }) | (RepoCheckTotals & { groups: CheckGroup[] });

interface ActiveSpecTasks {
  spec: string;
  projects: string[];
  tasks: SpecTaskFeatures[];
}

function gatherActiveSpecs(repoRoot: string, config: Config, active: string[]): ActiveSpecTasks[] {
  const result: ActiveSpecTasks[] = [];
  for (const name of active) {
    // A spec that fails to load is `specrun status`' business, not the map's.
    try {
      const base = specWorkspace({ repoRoot, config }, name).path;
      const { spec } = loadSpec(base, config, name);
      result.push({
        spec: name,
        projects: spec.projects ?? [],
        tasks: spec.tasks.map((task) => ({
          spec: name,
          task: task.id,
          features: task.features ?? [],
        })),
      });
    } catch {
      continue;
    }
  }
  return result;
}

function archivedSpecNames(repoRoot: string, config: Config): string[] {
  const archived = archiveRoot(repoRoot, config);
  if (!existsSync(archived)) return [];
  return readdirSync(archived, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** IXD-9: feature map, ADR and index checks in one pass; null when there is nothing to check. */
export function runRepoCheck(repoRoot: string, config: Config): RepoCheckResult | null {
  return isProjectMode(config)
    ? runProjectCheck(repoRoot, config)
    : runSingleMapCheck(repoRoot, config);
}

function adrIdsOf(adrSet: AdrSet | null): string[] {
  return (adrSet?.adrs ?? []).flatMap((adr) =>
    adr.frontmatter === null ? [] : [adr.frontmatter.id],
  );
}

function adrProblems(adrSet: AdrSet, config: Config, knownSpecs: string[]): Problem[] {
  return checkAdrs(adrSet, {
    knownSpecs,
    specsDir: config.specsDir,
    projects: config.projects.map((project) => project.name),
  });
}

function runSingleMapCheck(repoRoot: string, config: Config): RepoCheckResult | null {
  const map = loadFeatureMap(repoRoot, config);
  const adrSet = loadAdrs(repoRoot, config);
  if (map === null && adrSet === null) return null;

  const active = listSpecs(repoRoot, config);
  const knownSpecs = [...active, ...archivedSpecNames(repoRoot, config)];
  const problems: Problem[] = [];

  if (map !== null) {
    problems.push(
      ...checkFeatureMap(map, {
        repoRoot,
        config,
        specTaskFeatures: gatherActiveSpecs(repoRoot, config, active).flatMap((s) => s.tasks),
        knownSpecs,
        adrIds: adrIdsOf(adrSet),
      }),
    );
  }
  if (adrSet !== null) problems.push(...adrProblems(adrSet, config, knownSpecs));
  const generated = generateIndex(repoRoot, config);
  if (generated !== null) problems.push(...indexProblems(repoRoot, generated));

  return { problems, features: map?.docs.length ?? 0, adrs: adrSet?.adrs.length ?? 0 };
}

function runProjectCheck(repoRoot: string, config: Config): RepoCheckResult | null {
  const projects = resolveProjects(config);
  const maps = projects.map((project) => ({
    project,
    map: loadFeatureMapAt(repoRoot, project.featuresDir),
  }));
  const adrSet = loadAdrs(repoRoot, config);
  const rootReadme = `${normalizeRepoPath(config.featuresDir)}/${FEATURE_MAP_FILE}`;
  const hasRootMap = existsSync(join(repoRoot, rootReadme));
  if (maps.every(({ map }) => map === null) && adrSet === null && !hasRootMap) return null;

  const active = listSpecs(repoRoot, config);
  const knownSpecs = [...active, ...archivedSpecNames(repoRoot, config)];
  const specs = gatherActiveSpecs(repoRoot, config, active);
  const specTaskFeatures = specs.flatMap((s) => s.tasks);
  const adrIds = adrIdsOf(adrSet);
  const projectIds = new Map(
    maps.map(({ project, map }) => [project.name, featureIds(map)] as const),
  );

  const indexes = generateIndexes(repoRoot, config);
  const indexAt = (path: string): GeneratedIndex | null =>
    indexes.find((index) => index.path === path) ?? null;

  const groups: CheckGroup[] = maps.map(({ project, map }): CheckGroup => {
    const features: CheckPart =
      map === null
        ? { name: 'features', status: 'skipped', note: 'no feature map (skipped)' }
        : {
            name: 'features',
            status: 'checked',
            problems: checkFeatureMap(map, {
              repoRoot,
              config,
              specTaskFeatures,
              knownSpecs,
              adrIds,
              scope: {
                kind: 'project',
                project: project.name,
                featuresDir: project.featuresDir,
                projectIds,
              },
            }),
          };
    // MRD-8: a project with no map and no tagged ADRs gets no index, so there is none to check.
    const index = indexAt(project.indexFile);
    const parts: CheckPart[] =
      index === null
        ? [features]
        : [
            features,
            {
              name: 'index',
              status: 'checked',
              problems: [
                ...indexProblems(repoRoot, index),
                ...claudeImportProblems(repoRoot, project),
              ],
            },
          ];
    return { kind: 'project', label: project.name, parts };
  });

  const repoProblems: Problem[] = [];
  if (hasRootMap) {
    repoProblems.push({
      path: rootReadme,
      message:
        'root feature map is ignored because projects are configured — move it into a project',
      level: 'warning',
    });
  }
  for (const spec of specs) {
    if (spec.projects.length === 0) {
      repoProblems.push({
        path: `${config.specsDir}/${spec.spec}/tasks.yaml`,
        message: "no projects — every project's verify steps run",
        level: 'warning',
      });
    }
  }
  repoProblems.push(
    ...checkUnmappedTaskFeatures({
      specsDir: config.specsDir,
      specTaskFeatures,
      projects: projects.map((project) => project.name),
      mappedProjects: new Set(
        maps.flatMap(({ project, map }) => (map === null ? [] : [project.name])),
      ),
    }),
  );
  if (repoProblems.length > 0) {
    groups.push({
      kind: 'repo',
      label: 'repo',
      parts: [{ name: null, status: 'checked', problems: repoProblems }],
    });
  }

  groups.push({
    kind: 'adrs',
    label: 'ADRs',
    parts: [
      adrSet === null
        ? { name: null, status: 'skipped', note: `no ${config.adrDir}/ (skipped)` }
        : { name: null, status: 'checked', problems: adrProblems(adrSet, config, knownSpecs) },
    ],
  });
  const generated = indexAt(config.indexFile);
  groups.push({
    kind: 'index',
    label: 'root index',
    parts: [
      generated === null
        ? { name: null, status: 'skipped', note: 'nothing to index (skipped)' }
        : { name: null, status: 'checked', problems: indexProblems(repoRoot, generated) },
    ],
  });

  return {
    problems: groups.flatMap((group) =>
      group.parts.flatMap((part) => (part.status === 'checked' ? part.problems : [])),
    ),
    features: maps.reduce((sum, { map }) => sum + (map?.docs.length ?? 0), 0),
    adrs: adrSet?.adrs.length ?? 0,
    groups,
  };
}

function featureIds(map: FeatureMap | null): ReadonlySet<string> {
  return new Set((map?.docs ?? []).map((doc) => doc.idFromPath));
}

/** A generated index file is missing (warning) or differs from the generated text (error). */
function indexProblems(repoRoot: string, generated: GeneratedIndex): Problem[] {
  const file = join(repoRoot, generated.path);
  if (!existsSync(file)) {
    return [
      {
        path: generated.path,
        message: 'index file is missing — run specrun index',
        level: 'warning',
      },
    ];
  }
  if (readFileSync(file, 'utf8') !== generated.text) {
    return [
      { path: generated.path, message: 'index is stale — run specrun index', level: 'error' },
    ];
  }
  return [];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** MRD-10: the project's `CLAUDE.md` imports its index, so sessions working there see it. */
function claudeImportProblems(
  repoRoot: string,
  project: Pick<ResolvedProject, 'root' | 'indexFile'>,
): Problem[] {
  const claudeFile = posix.join(project.root, 'CLAUDE.md');
  const importLine = `@${posix.relative(project.root, project.indexFile)}`;
  const absolute = join(repoRoot, claudeFile);
  const imports =
    existsSync(absolute) &&
    new RegExp(`(^|\\s)${escapeRegExp(importLine)}(\\s|$)`, 'm').test(
      readFileSync(absolute, 'utf8'),
    );
  if (imports) return [];
  return [
    {
      path: claudeFile,
      message: `does not import the project index — add "${importLine}"`,
      level: 'warning',
    },
  ];
}
