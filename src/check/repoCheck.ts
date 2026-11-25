import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkAdrs } from '../adr/checkAdrs.js';
import { loadAdrs } from '../adr/loadAdrs.js';
import { archiveRoot } from '../archive/history.js';
import type { Config } from '../config/configSchema.js';
import { checkFeatureMap, type SpecTaskFeatures } from '../features/checkFeatureMap.js';
import { loadFeatureMap } from '../features/loadFeatureMap.js';
import type { Problem } from '../features/markdown.js';
import { generateIndex } from '../index/syncIndex.js';
import { listSpecs, loadSpec } from '../spec/loadSpec.js';
import { activeSpecFiles } from '../cli/cliDeps.js';

export interface RepoCheckResult {
  problems: Problem[];
  /** Feature docs in the map. */
  features: number;
  /** ADR files in `adrDir`. */
  adrs: number;
}

function gatherTaskFeatures(
  repoRoot: string,
  config: Config,
  active: string[],
): SpecTaskFeatures[] {
  const result: SpecTaskFeatures[] = [];
  for (const name of active) {
    // A spec that fails to load is `specrun status`' business, not the map's.
    try {
      const { base } = activeSpecFiles(repoRoot, config, name);
      const { spec } = loadSpec(base, config, name);
      for (const task of spec.tasks) {
        result.push({ spec: name, task: task.id, features: task.features ?? [] });
      }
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
  const map = loadFeatureMap(repoRoot, config);
  const adrSet = loadAdrs(repoRoot, config);
  if (map === null && adrSet === null) return null;

  const active = listSpecs(repoRoot, config);
  const knownSpecs = [...active, ...archivedSpecNames(repoRoot, config)];
  const problems: Problem[] = [];

  if (map !== null) {
    const adrIds = (adrSet?.adrs ?? []).flatMap((adr) =>
      adr.frontmatter === null ? [] : [adr.frontmatter.id],
    );
    problems.push(
      ...checkFeatureMap(map, {
        repoRoot,
        config,
        specTaskFeatures: gatherTaskFeatures(repoRoot, config, active),
        knownSpecs,
        adrIds,
      }),
    );
  }
  if (adrSet !== null) {
    problems.push(...checkAdrs(adrSet, { knownSpecs, specsDir: config.specsDir }));
  }

  const generated = generateIndex(repoRoot, config);
  if (generated !== null) {
    const file = join(repoRoot, config.indexFile);
    if (!existsSync(file)) {
      problems.push({
        path: config.indexFile,
        message: 'index file is missing — run specrun index',
        level: 'warning',
      });
    } else if (readFileSync(file, 'utf8') !== generated.text) {
      problems.push({
        path: config.indexFile,
        message: 'index is stale — run specrun index',
        level: 'error',
      });
    }
  }

  return { problems, features: map?.docs.length ?? 0, adrs: adrSet?.adrs.length ?? 0 };
}
