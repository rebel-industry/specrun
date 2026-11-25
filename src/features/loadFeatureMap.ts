import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { FeatureFrontmatterSchema, type FeatureFrontmatter } from './featureSchema.js';
import {
  headings,
  markdownFiles,
  parseFrontmatter,
  sectionLines,
  type Problem,
} from './markdown.js';
import { definedNodes, mermaidBlocks } from './mermaidNodes.js';

export type { Problem } from './markdown.js';

export const FEATURE_MAP_FILE = 'README.md';

export interface FeatureIndexRow {
  id: string;
  /** Target of the ID cell's `[id](link)`; null when the cell is no link. */
  link: string | null;
  title: string;
  /** Third cell, trimmed; the feature's summary in the index (IXD-7). */
  summary: string;
}

export interface FeatureMapReadme {
  path: string;
  /** Number of fenced `mermaid` blocks (FMD-2 wants exactly one). */
  mermaidBlocks: number;
  /** Nodes defined across all mermaid blocks, unique. */
  nodes: string[];
  /** Rows of the `## Features` table, header and separator excluded. */
  rows: FeatureIndexRow[];
}

export interface FeatureDoc {
  /** Repo-relative, `/`-separated: `<featuresDir>/<area>/<name>.md`. */
  path: string;
  /** `<area>/<name>`, not validated — the check compares it with the pattern and `id`. */
  idFromPath: string;
  /** null when the frontmatter is missing or invalid (a problem says why). */
  frontmatter: FeatureFrontmatter | null;
  /** `## ` headings in document order. */
  sections: string[];
  /** Top-level `- ` bullets of `## Capabilities`. */
  capabilities: number;
}

export interface FeatureMap {
  readme: FeatureMapReadme | null;
  docs: FeatureDoc[];
  problems: Problem[];
}

/** The single-map mode map at the root `featuresDir`; see `loadFeatureMapAt`. */
export function loadFeatureMap(repoRoot: string, config: Config): FeatureMap | null {
  return loadFeatureMapAt(repoRoot, config.featuresDir);
}

/**
 * Reads the feature folder `featuresDir` (repo-relative) into a typed model without judging it
 * (that is `checkFeatureMap`'s job); `null` when the folder does not exist (FMD-1). Never throws
 * on content.
 */
export function loadFeatureMapAt(repoRoot: string, folder: string): FeatureMap | null {
  const featuresDir = folder.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = join(repoRoot, featuresDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) return null;

  const problems: Problem[] = [];
  const readmePath = join(root, FEATURE_MAP_FILE);
  const readme = existsSync(readmePath)
    ? parseReadme(`${featuresDir}/${FEATURE_MAP_FILE}`, readFileSync(readmePath, 'utf8'), problems)
    : null;

  const docs: FeatureDoc[] = [];
  for (const relative of markdownFiles(root)) {
    const path = `${featuresDir}/${relative}`;
    const parts = relative.split('/');
    if (parts.length === 1 && relative === FEATURE_MAP_FILE) continue;
    if (parts.length !== 2) {
      problems.push({
        path,
        message: 'not a feature doc: feature docs live at <featuresDir>/<area>/<name>.md',
        level: 'warning',
      });
      continue;
    }
    const idFromPath = relative.slice(0, -'.md'.length);
    docs.push(parseDoc(path, idFromPath, readFileSync(join(root, relative), 'utf8'), problems));
  }
  return { readme, docs, problems };
}

function parseReadme(path: string, markdown: string, problems: Problem[]): FeatureMapReadme {
  const blocks = mermaidBlocks(markdown);
  const nodes: string[] = [];
  for (const block of blocks) {
    for (const node of definedNodes(block)) if (!nodes.includes(node)) nodes.push(node);
  }
  const table = sectionLines(markdown, 'Features');
  if (table === null) {
    problems.push({ path, message: 'no "## Features" section', level: 'error' });
  }
  return {
    path,
    mermaidBlocks: blocks.length,
    nodes,
    rows: parseRows(path, table ?? [], problems),
  };
}

const SEPARATOR_ROW = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
const LINK_CELL = /^\[([^\]]*)\]\(([^)]*)\)$/;

function parseRows(path: string, lines: string[], problems: Problem[]): FeatureIndexRow[] {
  const rows: FeatureIndexRow[] = [];
  let headerSeen = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('|')) continue;
    if (!headerSeen) {
      headerSeen = true;
      continue;
    }
    if (SEPARATOR_ROW.test(line)) continue;
    const cells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
    const [idCell, title, summary] = cells;
    if (cells.length < 3 || idCell === undefined || title === undefined || summary === undefined) {
      problems.push({
        path,
        message: `features row is not "ID | Title | Summary": ${line}`,
        level: 'error',
      });
      continue;
    }
    const link = LINK_CELL.exec(idCell);
    rows.push(
      link === null
        ? { id: idCell, link: null, title, summary }
        : { id: link[1] ?? '', link: link[2] ?? '', title, summary },
    );
  }
  return rows;
}

function parseDoc(
  path: string,
  idFromPath: string,
  markdown: string,
  problems: Problem[],
): FeatureDoc {
  const { frontmatter, body } = parseFrontmatter(
    path,
    markdown,
    FeatureFrontmatterSchema,
    problems,
  );
  return {
    path,
    idFromPath,
    frontmatter,
    sections: headings(body),
    capabilities: (sectionLines(body, 'Capabilities') ?? []).filter((line) => line.startsWith('- '))
      .length,
  };
}
