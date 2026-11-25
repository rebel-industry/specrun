import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { FEATURE_MAP_FILE, loadFeatureMapAt } from '../../features/loadFeatureMap.js';
import type { PlannedFileChange } from '../configWizard.js';

/** A valid map without features: `checkFeatureMap` finds nothing to complain about (MRD-20). */
export function renderEmptyMap(name: string): string {
  return `# ${name} feature map

This map lists what users can do with ${name}, one feature per row.

\`\`\`mermaid
flowchart LR
\`\`\`

## Features

| ID | Title | Summary |
| -- | ----- | ------- |
`;
}

export function renderEmptyGlossary(name: string): string {
  return `# ${name} Glossary

The terms of the ${name} domain and how they relate.

## Terms

## Relationships

## Flagged ambiguities
`;
}

export function mapReadmePath(featuresDir: string): string {
  return `${featuresDir.replace(/\/+$/, '')}/${FEATURE_MAP_FILE}`;
}

/** The map is on when its README exists. */
export function mapExists(repoRoot: string, featuresDir: string): boolean {
  return existsSync(join(repoRoot, mapReadmePath(featuresDir)));
}

/** `README + 16 feature docs` for a map with features or index rows; null when it is empty. */
export function describeMapContent(repoRoot: string, featuresDir: string): string | null {
  const map = loadFeatureMapAt(repoRoot, featuresDir);
  if (map === null || map.readme === null) return null;
  const docs = map.docs.length;
  if (docs === 0 && map.readme.rows.length === 0) return null;
  return `${featuresDir}: README + ${docs} feature ${docs === 1 ? 'doc' : 'docs'}`;
}

const TERM_ENTRY = /^\*\*[^*]+\*\*:/;

/** Term entries (`**Term**:`) under `## Terms`. */
export function countGlossaryTerms(text: string): number {
  let inTerms = false;
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) inTerms = line.trim() === '## Terms';
    else if (inTerms && TERM_ENTRY.test(line)) count += 1;
  }
  return count;
}

/** `docs/GLOSSARY.md: 12 terms` for a glossary with entries; null when missing or empty. */
export function describeGlossaryContent(repoRoot: string, glossary: string): string | null {
  const file = join(repoRoot, glossary);
  if (!existsSync(file)) return null;
  const terms = countGlossaryTerms(readFileSync(file, 'utf8'));
  return terms === 0 ? null : `${glossary}: ${terms} ${terms === 1 ? 'term' : 'terms'}`;
}

/** Creates files (with their folders) and deletes paths recursively; repo-relative paths. */
export function applyPlannedChanges(
  repoRoot: string,
  changes: readonly PlannedFileChange[],
  onApplied: (change: PlannedFileChange) => void = () => undefined,
): void {
  for (const change of changes) {
    const target = join(repoRoot, change.path);
    if (change.kind === 'create') {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, change.content);
    } else {
      rmSync(target, { recursive: true, force: true });
    }
    onApplied(change);
  }
}
