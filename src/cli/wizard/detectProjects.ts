import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonFile } from '../../config/loadConfig.js';
import { LOCKFILES } from '../configWizard.js';

const MAX_DEPTH = 2;
const SKIPPED_FOLDERS = new Set(['node_modules']);
const PREFERRED_SCRIPTS = ['typecheck', 'lint', 'test'] as const;

/** Exact file names, or `*.ext` for a suffix; the first match labels the candidate. */
const PROJECT_FILES = [
  'package.json',
  '*.sln',
  '*.csproj',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
] as const;

export interface ProjectCandidate {
  /** Repo-relative, forward slashes. */
  root: string;
  /** The project file that made the folder a candidate. */
  file: string;
}

export interface ProposedStep {
  /** The script part of the proposed step name (`<project>-<script>`). */
  script: string;
  command: string;
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function projectFileOf(files: readonly string[]): string | null {
  for (const pattern of PROJECT_FILES) {
    const found = pattern.startsWith('*')
      ? files.find((file) => file.endsWith(pattern.slice(1)))
      : files.find((file) => file === pattern);
    if (found !== undefined) return found;
  }
  return null;
}

/** Folders up to two levels below the repo root holding a project file, minus existing roots. */
export function detectCandidates(
  repoRoot: string,
  existingRoots: readonly string[],
): ProjectCandidate[] {
  const found: ProjectCandidate[] = [];
  const visit = (relative: string, depth: number): void => {
    const absolute = relative === '' ? repoRoot : join(repoRoot, relative);
    const folders = readdirSync(absolute, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name),
      )
      .map((entry) => entry.name)
      .sort();
    for (const name of folders) {
      const root = relative === '' ? name : `${relative}/${name}`;
      if (!existingRoots.includes(root)) {
        const file = projectFileOf(filesIn(join(repoRoot, root)));
        if (file !== null) found.push({ root, file });
      }
      if (depth < MAX_DEPTH) visit(root, depth + 1);
    }
  };
  visit('', 1);
  return found.sort((a, b) => a.root.localeCompare(b.root));
}

function packageScripts(folder: string): Record<string, unknown> | null {
  const pkg = readJsonFile(join(folder, 'package.json'));
  if (!pkg.ok || typeof pkg.value !== 'object' || pkg.value === null) return null;
  const scripts = 'scripts' in pkg.value ? pkg.value.scripts : null;
  return typeof scripts === 'object' && scripts !== null
    ? (scripts as Record<string, unknown>)
    : null;
}

/** package.json scripts (`check`, else typecheck/lint/test) and a `*.sln` as ready commands. */
export function proposeSteps(repoRoot: string, root: string): ProposedStep[] {
  const folder = join(repoRoot, root);
  if (!existsSync(folder)) return [];
  const proposals: ProposedStep[] = [];
  const scripts = packageScripts(folder);
  if (scripts !== null) {
    const pm = LOCKFILES.find(({ file }) => existsSync(join(folder, file)))?.pm ?? 'npm';
    const names = 'check' in scripts ? ['check'] : PREFERRED_SCRIPTS.filter((n) => n in scripts);
    for (const script of names) {
      proposals.push({ script, command: `cd ${root} && ${pm} run ${script}` });
    }
  }
  const sln = filesIn(folder).find((file) => file.endsWith('.sln'));
  if (sln !== undefined)
    proposals.push({ script: 'test', command: `cd ${root} && dotnet test ${sln}` });
  return proposals;
}
