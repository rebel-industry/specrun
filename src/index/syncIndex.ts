import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adrProjects } from '../adr/adrSchema.js';
import { loadAdrs, type AdrDoc, type AdrSet } from '../adr/loadAdrs.js';
import type { Config } from '../config/configSchema.js';
import {
  isProjectMode,
  normalizeRepoPath,
  resolveProjects,
  type ResolvedProject,
} from '../config/projects.js';
import { loadFeatureMap, loadFeatureMapAt, type FeatureMap } from '../features/loadFeatureMap.js';
import {
  renderIndex,
  renderOverviewIndex,
  renderProjectIndex,
  type OverviewProject,
} from './renderIndex.js';

/**
 * Which index a generated file is: the only one in single-map mode, a project's, or the root
 * overview in project mode (MRD-8).
 */
export type IndexScope =
  | { kind: 'single' }
  | { kind: 'project'; project: string }
  | { kind: 'overview'; projects: number };

export interface GeneratedIndex {
  /** Repo-relative path the text belongs at. */
  path: string;
  scope: IndexScope;
  text: string;
  features: number;
  decisions: number;
}

export interface WrittenIndex {
  /** The configured `indexFile` (a project's or the root one), repo-relative. */
  path: string;
  features: number;
  decisions: number;
  changed: boolean;
}

export interface WrittenIndexFile extends WrittenIndex {
  scope: IndexScope;
}

function validCount(adrs: AdrSet | null): number {
  return (adrs?.adrs ?? []).filter((adr) => adr.frontmatter !== null).length;
}

function rowCount(map: FeatureMap | null): number {
  return map?.readme?.rows.length ?? 0;
}

function adrSubset(adrs: AdrSet, keep: (projects: readonly string[]) => boolean): AdrSet {
  const kept = adrs.adrs.filter(
    (adr): adr is AdrDoc => adr.frontmatter !== null && keep(adrProjects(adr.frontmatter)),
  );
  return { adrs: kept, problems: [] };
}

function singleIndex(repoRoot: string, config: Config): GeneratedIndex[] {
  const map = loadFeatureMap(repoRoot, config);
  const adrs = loadAdrs(repoRoot, config);
  if (map === null && adrs === null) return [];
  return [
    {
      path: config.indexFile,
      scope: { kind: 'single' },
      text: renderIndex(map, adrs, config),
      features: rowCount(map),
      decisions: validCount(adrs),
    },
  ];
}

function projectIndex(
  repoRoot: string,
  config: Config,
  project: ResolvedProject,
  adrs: AdrSet | null,
): GeneratedIndex | null {
  const map = loadFeatureMapAt(repoRoot, project.featuresDir);
  const tagged = adrs === null ? null : adrSubset(adrs, (names) => names.includes(project.name));
  const decisions = validCount(tagged);
  if (map === null && decisions === 0) return null;
  return {
    path: project.indexFile,
    scope: { kind: 'project', project: project.name },
    text: renderProjectIndex(project, map, decisions === 0 ? null : tagged, config),
    features: rowCount(map),
    decisions,
  };
}

/** MRD-8: one index per project with content, then the root overview. */
function projectModeIndexes(repoRoot: string, config: Config): GeneratedIndex[] {
  const adrs = loadAdrs(repoRoot, config);
  const projects = resolveProjects(config);
  const perProject = projects.map((project) => projectIndex(repoRoot, config, project, adrs));
  const written = perProject.filter((index): index is GeneratedIndex => index !== null);
  if (written.length === 0 && adrs === null) return [];

  const overview: OverviewProject[] = projects.map((project, i) => ({
    name: project.name,
    root: project.root,
    summary: project.summary,
    indexFile: perProject[i] === null ? null : project.indexFile,
  }));
  const global = adrs === null ? null : adrSubset(adrs, (names) => names.length === 0);
  return [
    ...written,
    {
      path: config.indexFile,
      scope: { kind: 'overview', projects: projects.length },
      text: renderOverviewIndex(overview, global, config),
      features: 0,
      decisions: validCount(global),
    },
  ];
}

/** Every index of the mode; `[]` when there is nothing to index. Project indexes come first. */
export function generateIndexes(repoRoot: string, config: Config): GeneratedIndex[] {
  return isProjectMode(config)
    ? projectModeIndexes(repoRoot, config)
    : singleIndex(repoRoot, config);
}

/** The root `indexFile` (the overview in project mode); null when there is nothing to index. */
export function generateIndex(repoRoot: string, config: Config): GeneratedIndex | null {
  return generateIndexes(repoRoot, config).find((index) => index.path === config.indexFile) ?? null;
}

/** Every path `specrun index` may generate in this mode, normalized (root first). */
export function indexPaths(config: Config): string[] {
  return [
    normalizeRepoPath(config.indexFile),
    ...resolveProjects(config).map((project) => project.indexFile),
  ];
}

/** Writes every index whose content differs from the generated text; returns all of them. */
export function writeIndexes(repoRoot: string, config: Config): WrittenIndexFile[] {
  return generateIndexes(repoRoot, config).map((generated) => {
    const file = join(repoRoot, generated.path);
    const changed = !existsSync(file) || readFileSync(file, 'utf8') !== generated.text;
    if (changed) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, generated.text);
    }
    return {
      path: generated.path,
      scope: generated.scope,
      features: generated.features,
      decisions: generated.decisions,
      changed,
    };
  });
}

/**
 * Writes every index of the mode (see `writeIndexes`) and returns the root one; null when
 * there is nothing to index. Callers that only need the files on disk (the runner) use this.
 */
export function writeIndex(repoRoot: string, config: Config): WrittenIndex | null {
  const root = writeIndexes(repoRoot, config).find((index) => index.path === config.indexFile);
  if (root === undefined) return null;
  return {
    path: root.path,
    features: root.features,
    decisions: root.decisions,
    changed: root.changed,
  };
}
