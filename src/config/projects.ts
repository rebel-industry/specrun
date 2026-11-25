import { posix } from 'node:path';
// Type-only import: configSchema imports this module at runtime for its validation.
import type { Config, Project } from './configSchema.js';

/** A project with its defaults applied and its paths normalized (MRD-1). */
export interface ResolvedProject {
  name: string;
  root: string;
  summary: string | null;
  featuresDir: string;
  indexFile: string;
}

export interface ProjectPaths {
  featuresDir: string;
  indexFile: string;
}

/** Forward slashes, no `./` or doubled separators, no trailing slash — paths compare as strings. */
export function normalizeRepoPath(path: string): string {
  const normalized = posix.normalize(path.replaceAll('\\', '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

/** The only place that derives a project's paths from its root (MRD-1). */
export function projectPaths(
  project: Pick<Project, 'root' | 'featuresDir' | 'indexFile'>,
): ProjectPaths {
  return {
    featuresDir: normalizeRepoPath(
      project.featuresDir ?? posix.join(project.root, 'specrun/features'),
    ),
    indexFile: normalizeRepoPath(project.indexFile ?? posix.join(project.root, 'specrun/INDEX.md')),
  };
}

/** The configured projects in config order; `[]` in single-map mode. */
export function resolveProjects(config: Pick<Config, 'projects'>): ResolvedProject[] {
  return config.projects.map((project) => ({
    name: project.name,
    root: normalizeRepoPath(project.root),
    summary: project.summary ?? null,
    ...projectPaths(project),
  }));
}

/** At least one project configured; otherwise the repo is in single-map mode. */
export function isProjectMode(config: Pick<Config, 'projects'>): boolean {
  return config.projects.length > 0;
}
