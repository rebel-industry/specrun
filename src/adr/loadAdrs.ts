import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { headings, markdownFiles, parseFrontmatter, type Problem } from '../features/markdown.js';
import {
  ADR_ID_PATTERN,
  ADR_SECTIONS,
  AdrFrontmatterSchema,
  type AdrFrontmatter,
} from './adrSchema.js';

/** A file in `adrDir` that is no ADR (a folder overview). */
const README_FILE = 'README.md';

export interface AdrDoc {
  /** Repo-relative, `/`-separated: `<adrDir>/<id>.md`. */
  path: string;
  /** File name without `.md`, not necessarily a valid id (a problem says so). */
  idFromPath: string;
  /** null when the frontmatter is missing or invalid (a problem says why). */
  frontmatter: AdrFrontmatter | null;
  /** `## ` headings in document order. */
  sections: string[];
}

export interface AdrSet {
  /** Sorted by id. */
  adrs: AdrDoc[];
  problems: Problem[];
}

/**
 * Reads `<adrDir>/*.md` into a typed model and reports the problems of single files; the rules
 * across ADRs are not judged here. `null` when the repo has no ADRs (IXD-3). Never throws on
 * content.
 */
export function loadAdrs(repoRoot: string, config: Config): AdrSet | null {
  const adrDir = config.adrDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = join(repoRoot, adrDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) return null;

  const problems: Problem[] = [];
  const adrs: AdrDoc[] = [];
  for (const relative of markdownFiles(root)) {
    const path = `${adrDir}/${relative}`;
    if (relative.includes('/')) {
      problems.push({
        path,
        message: 'not an ADR: ADRs live at <adrDir>/<id>.md',
        level: 'warning',
      });
      continue;
    }
    if (relative === README_FILE) continue;
    adrs.push(parseAdr(path, relative.slice(0, -'.md'.length), root, problems));
  }
  adrs.sort((a, b) => (a.idFromPath < b.idFromPath ? -1 : a.idFromPath > b.idFromPath ? 1 : 0));
  return { adrs, problems };
}

function parseAdr(path: string, idFromPath: string, root: string, problems: Problem[]): AdrDoc {
  const markdown = readFileSync(join(root, `${idFromPath}.md`), 'utf8');
  if (!ADR_ID_PATTERN.test(idFromPath)) {
    problems.push({
      path,
      message: `file name "${idFromPath}" is not a valid ADR id (kebab-case slug, e.g. cache-feature-map-in-memory)`,
      level: 'error',
    });
  }
  const { frontmatter, body } = parseFrontmatter(path, markdown, AdrFrontmatterSchema, problems);
  if (frontmatter !== null && frontmatter.id !== idFromPath) {
    problems.push({
      path,
      message: `id "${frontmatter.id}" does not match the file name "${idFromPath}.md"`,
      level: 'error',
    });
  }
  const sections = headings(body);
  checkSections(path, sections, problems);
  return { path, idFromPath, frontmatter, sections };
}

function checkSections(path: string, sections: string[], problems: Problem[]): void {
  for (const required of ADR_SECTIONS) {
    if (!sections.includes(required)) {
      problems.push({ path, message: `missing section "## ${required}"`, level: 'error' });
    }
  }
  const present = sections.filter((section): section is (typeof ADR_SECTIONS)[number] =>
    (ADR_SECTIONS as readonly string[]).includes(section),
  );
  const expected = ADR_SECTIONS.filter((section) => present.includes(section));
  if (present.join('\n') !== expected.join('\n')) {
    problems.push({
      path,
      message: `sections out of order: expected ${ADR_SECTIONS.map((s) => `"## ${s}"`).join(', ')}`,
      level: 'error',
    });
  }
}
