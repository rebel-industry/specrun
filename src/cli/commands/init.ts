import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { CONFIG_FILE, findRepoRoot, loadConfig, readJsonFile } from '../../config/loadConfig.js';
import { SpecrunError } from '../../errors.js';
import { ensureLine } from '../../git/ensureLine.js';
import type { Config } from '../../config/configSchema.js';
import { isProjectMode, resolveProjects } from '../../config/projects.js';
import { generateIndexes, indexPaths, writeIndexes } from '../../index/syncIndex.js';
import { runCommand, type ProcessRunner } from '../../process/run.js';
import type { CliDeps } from '../cliDeps.js';
import {
  defaultAnswers,
  detectDefaults,
  mergeConfig,
  parseExisting,
  type PlannedFileChange,
  runCheck,
} from '../configWizard.js';
import { applyPlannedChanges, mapReadmePath } from '../wizard/docsScaffold.js';
import { runMenu, walkFirstRun } from '../wizard/menu.js';

export interface SetupConfigOptions {
  /** Ask the questions; otherwise detected defaults and the existing values are written. */
  interactive: boolean;
  run?: ProcessRunner;
}

function readExisting(path: string): Record<string, unknown> | null {
  if (!existsSync(path)) return null;
  const json = readJsonFile(path);
  if (!json.ok || typeof json.value !== 'object' || json.value === null) {
    throw new SpecrunError('config-invalid', `${CONFIG_FILE} is not a JSON object`, [
      json.ok ? 'fix or delete it, then run specrun init again' : json.error,
    ]);
  }
  return json.value as Record<string, unknown>;
}

const MAP_HINT = 'next: bootstrap it with /specrun:feature-map in Claude Code';
const GLOSSARY_HINT = 'next: add terms with /specrun:glossary in Claude Code';

function hintsFor(config: Config, changes: readonly PlannedFileChange[]): string[] {
  const created = new Set(changes.filter((c) => c.kind === 'create').map((c) => c.path));
  const mapDirs = isProjectMode(config)
    ? resolveProjects(config).map((project) => project.featuresDir)
    : [config.featuresDir];
  const hints: string[] = [];
  if (mapDirs.some((dir) => created.has(mapReadmePath(dir)))) hints.push(MAP_HINT);
  if (created.has(config.glossary)) hints.push(GLOSSARY_HINT);
  return hints;
}

/** A generated index with nothing left to index goes away together with its content. */
function removeStaleIndexes(repoRoot: string, config: Config, deps: CliDeps): void {
  const live = new Set(generateIndexes(repoRoot, config).map((index) => index.path));
  for (const path of indexPaths(config)) {
    if (live.has(path) || !existsSync(join(repoRoot, path))) continue;
    rmSync(join(repoRoot, path), { force: true });
    deps.stdout(`✔ deleted ${path}\n`);
  }
}

const VERBS: Record<PlannedFileChange['kind'], string> = {
  create: 'created',
  delete: 'deleted',
  prettierrc: 'created',
  ignore: 'updated',
};

function applyChanges(
  repoRoot: string,
  changes: readonly PlannedFileChange[],
  deps: CliDeps,
): void {
  applyPlannedChanges(repoRoot, changes, (change) =>
    deps.stdout(`✔ ${VERBS[change.kind]} ${change.path}\n`),
  );
}

/** Indexes list what the changes just created or removed, and which projects exist. */
function regenerateIndexes(
  repoRoot: string,
  changes: readonly PlannedFileChange[],
  deps: CliDeps,
): void {
  const config = loadConfig(repoRoot);
  const existed = new Set(indexPaths(config).filter((path) => existsSync(join(repoRoot, path))));
  for (const index of writeIndexes(repoRoot, config)) {
    if (!existed.has(index.path)) deps.stdout(`✔ created ${index.path}\n`);
  }
  removeStaleIndexes(repoRoot, config, deps);
  for (const hint of hintsFor(config, changes)) deps.stdout(`${hint}\n`);
}

/** Resolved projects of the config on disk, compared by value rather than raw JSON. */
function resolvedProjectsOnDisk(repoRoot: string): string {
  try {
    return JSON.stringify(resolveProjects(loadConfig(repoRoot)));
  } catch {
    return '[]';
  }
}

/** Writes specrun.config.json (merged into an existing one) and the git ignore/attributes lines. */
export async function setupConfig(
  repoRoot: string,
  deps: CliDeps,
  options: SetupConfigOptions,
): Promise<void> {
  const run = options.run ?? runCommand;
  const path = join(repoRoot, CONFIG_FILE);
  const raw = readExisting(path);
  const projectsBefore = raw === null ? '[]' : resolvedProjectsOnDisk(repoRoot);
  const existing = parseExisting(raw);
  const defaults = await detectDefaults(repoRoot, run);
  let answers = defaultAnswers(defaults, existing);
  if (options.interactive) {
    const prompter = deps.prompter();
    try {
      if (raw === null) {
        deps.stdout(`Setting up specrun in ${repoRoot} — Enter keeps the value in [brackets].\n`);
      }
      const input = {
        prompter,
        defaults,
        existing,
        repoRoot,
        write: deps.stdout,
        check: (steps: Parameters<typeof runCheck>[0]) => runCheck(steps, repoRoot, run),
      };
      answers = raw === null ? await walkFirstRun(input) : await runMenu(input);
    } finally {
      prompter.close();
    }
  }
  writeFileSync(path, `${JSON.stringify(mergeConfig(raw, answers), null, 2)}\n`);
  ensureLine(join(repoRoot, '.gitignore'), '.specrun/');
  ensureLine(join(repoRoot, '.gitattributes'), '**/events.jsonl merge=union');
  deps.stdout(`${raw === null ? 'Wrote' : 'Updated'} ${CONFIG_FILE}\n`);
  applyChanges(repoRoot, answers.plannedChanges, deps);
  const documentChanges = answers.plannedChanges.filter(
    (change) => change.kind === 'create' || change.kind === 'delete',
  );
  if (documentChanges.length > 0 || resolvedProjectsOnDisk(repoRoot) !== projectsBefore) {
    regenerateIndexes(repoRoot, documentChanges, deps);
  }
  if (!options.interactive && !defaults.checkFound && existing.verify === undefined) {
    deps.stdout(`No check script found — edit "verify" in ${CONFIG_FILE}.\n`);
  }
}

export function register(program: Command, deps: CliDeps): void {
  program
    .command('init')
    .description('Set up specrun.config.json interactively (or with --yes) and the git entries')
    .option('-y, --yes', 'no questions: detected defaults, existing values kept')
    .option('--force', 'with --yes: overwrite an existing specrun.config.json')
    .action(async (options: { yes?: boolean; force?: boolean }) => {
      const repoRoot = findRepoRoot(deps.cwd);
      const interactive = deps.interactive && options.yes !== true;
      // Without questions an existing config would change silently, so that needs --force.
      if (!interactive && existsSync(join(repoRoot, CONFIG_FILE)) && options.force !== true) {
        throw new SpecrunError('config-invalid', `${CONFIG_FILE} already exists`, [
          'run specrun init in a terminal to change it, or use --force',
        ]);
      }
      await setupConfig(repoRoot, deps, { interactive });
    });
}
