import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadAdrs } from '../adr/loadAdrs.js';
import type { Config } from '../config/configSchema.js';
import { loadFeatureMap } from '../features/loadFeatureMap.js';
import { renderIndex } from './renderIndex.js';

export interface GeneratedIndex {
  text: string;
  features: number;
  decisions: number;
}

export interface WrittenIndex {
  /** The configured `indexFile`, repo-relative. */
  path: string;
  features: number;
  decisions: number;
  changed: boolean;
}

/** Loads feature map and ADRs and renders the index; null when there is nothing to index. */
export function generateIndex(repoRoot: string, config: Config): GeneratedIndex | null {
  const map = loadFeatureMap(repoRoot, config);
  const adrs = loadAdrs(repoRoot, config);
  if (map === null && adrs === null) return null;
  return {
    text: renderIndex(map, adrs, config),
    features: map?.readme?.rows.length ?? 0,
    decisions: (adrs?.adrs ?? []).filter((adr) => adr.frontmatter !== null).length,
  };
}

/** Writes `indexFile` when its content differs from the generated text. */
export function writeIndex(repoRoot: string, config: Config): WrittenIndex | null {
  const generated = generateIndex(repoRoot, config);
  if (generated === null) return null;
  const file = join(repoRoot, config.indexFile);
  const changed = !existsSync(file) || readFileSync(file, 'utf8') !== generated.text;
  if (changed) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, generated.text);
  }
  return {
    path: config.indexFile,
    features: generated.features,
    decisions: generated.decisions,
    changed,
  };
}
