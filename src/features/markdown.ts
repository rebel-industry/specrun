import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { z } from 'zod';
import { formatIssues } from '../config/loadConfig.js';

/** Something a loader couldn't parse, or a file it doesn't know what to do with. */
export interface Problem {
  /** Repo-relative, `/`-separated. */
  path: string;
  message: string;
  level: 'error' | 'warning';
}

/** `.md` files under `root`, relative and `/`-separated, sorted. */
export function markdownFiles(root: string, prefix = ''): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) files.push(...markdownFiles(root, relative));
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(relative);
  }
  return files.sort();
}

export function parseYaml(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: parse(text) as unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message.split('\n')[0] ?? message };
  }
}

export function splitFrontmatter(markdown: string): { yaml: string | null; body: string } {
  const lines = markdown.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { yaml: null, body: markdown };
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (close === -1) return { yaml: null, body: markdown };
  return { yaml: lines.slice(1, close).join('\n'), body: lines.slice(close + 1).join('\n') };
}

/**
 * Splits off the frontmatter and validates it against `schema`; a missing frontmatter, broken
 * YAML or a schema violation is pushed as an error and yields `frontmatter: null`.
 */
export function parseFrontmatter<T>(
  path: string,
  markdown: string,
  schema: z.ZodType<T>,
  problems: Problem[],
): { frontmatter: T | null; body: string } {
  const { yaml, body } = splitFrontmatter(markdown);
  if (yaml === null) {
    problems.push({ path, message: 'no YAML frontmatter (--- … ---)', level: 'error' });
    return { frontmatter: null, body };
  }
  const value = parseYaml(yaml);
  if (!value.ok) {
    problems.push({
      path,
      message: `frontmatter is not valid YAML: ${value.error}`,
      level: 'error',
    });
    return { frontmatter: null, body };
  }
  const parsed = schema.safeParse(value.value);
  if (parsed.success) return { frontmatter: parsed.data, body };
  const issues = formatIssues(parsed.error).join('; ');
  problems.push({ path, message: `invalid frontmatter: ${issues}`, level: 'error' });
  return { frontmatter: null, body };
}

const FENCE = /^\s*(?:`{3,}|~{3,})/;
const H2 = /^##\s+(.+?)\s*#*\s*$/;

/** Lines outside fenced code blocks, so a `## ` or `- ` inside an example doesn't count. */
export function proseLines(markdown: string): string[] {
  const lines: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (FENCE.test(line)) inFence = !inFence;
    else if (!inFence) lines.push(line);
  }
  return lines;
}

/** `## ` headings in document order, fenced code excluded. */
export function headings(markdown: string): string[] {
  return proseLines(markdown).flatMap((line) => {
    const match = H2.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

/** Lines of the first `## <title>` section up to the next H1/H2; null when there is none. */
export function sectionLines(markdown: string, title: string): string[] | null {
  const lines = proseLines(markdown);
  const start = lines.findIndex((line) => H2.exec(line)?.[1] === title);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,2}\s/.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}
