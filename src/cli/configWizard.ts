import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { z } from 'zod';
import type { VerifyStep } from '../verify/verify.js';
import {
  DEFAULT_IMPROVE_EVERY,
  DEFAULT_SILENT_WINDOW,
  DEFAULT_SPECS_DIR,
  SilentWindowSchema,
  type SilentWindow,
} from '../config/configSchema.js';
import { readJsonFile } from '../config/loadConfig.js';
import { runShell, type ProcessRunner } from '../process/run.js';

const GUESSED_SCRIPTS = ['typecheck', 'lint', 'test'] as const;
// Exits 1 on purpose: a run with unconfigured verification must not pass silently.
export const PLACEHOLDER_CHECK = 'echo "configure the check command" && exit 1';
const CHECK_TAIL_LINES = 15;

/** Lockfile → package manager and its reproducible install, first match wins. */
export const LOCKFILES: readonly { file: string; pm: string; setup: string }[] = [
  { file: 'pnpm-lock.yaml', pm: 'pnpm', setup: 'pnpm install --frozen-lockfile' },
  { file: 'yarn.lock', pm: 'yarn', setup: 'yarn install --immutable' },
  { file: 'bun.lock', pm: 'bun', setup: 'bun install --frozen-lockfile' },
  { file: 'bun.lockb', pm: 'bun', setup: 'bun install --frozen-lockfile' },
  { file: 'package-lock.json', pm: 'npm', setup: 'npm ci' },
];

export interface ProjectDefaults {
  setup: string | null;
  check: string;
  /** False when package.json has no script the check could be built from. */
  checkFound: boolean;
  /** Ignored `.env*` files of the main checkout, which a new worktree would miss. */
  envFiles: string[];
  /** A `prettier` dependency in package.json or a Prettier config file in the repo root. */
  prettier: boolean;
}

export interface WizardAnswers {
  specsDir: string;
  worktree: boolean;
  worktreeFiles: string[];
  setup: string | null;
  verify: VerifyStep[];
  /** Keys below stay absent on write unless the file (or a section) has them. */
  verifyFinal?: VerifyStep[];
  projects?: unknown[];
  featuresDir?: string;
  glossary?: string;
  limits: { sessionMinLeft: number; weeklyMinLeft: number };
  chimeOnFinish: boolean;
  /** null: never silent. */
  chimeSilentBetween: SilentWindow | null;
  improveAfterRun: boolean;
  /** null: never offer an improve session. */
  improveEvery: number | null;
  /** File changes applied on Done after the config is written (filled by the Docs/Projects sections). */
  plannedChanges: PlannedFileChange[];
}

export type PlannedFileChange =
  | { kind: 'create'; path: string; content: string }
  | { kind: 'delete'; path: string }
  /** `.prettierrc` of specsDir (CTD-18): written only when the file does not exist yet. */
  | { kind: 'prettierrc'; path: string; content: string }
  /** A line of the root `.prettierignore`, added once. */
  | { kind: 'ignore'; path: string; lines: string[] };

// Lenient: a hand-edited config with a wrong value still prefills everything else.
const ExistingSchema = z.looseObject({
  specsDir: z.string().min(1).optional().catch(undefined),
  worktree: z.boolean().optional().catch(undefined),
  worktreeFiles: z.array(z.string()).optional().catch(undefined),
  setup: z.string().nullable().optional().catch(undefined),
  verify: z
    .array(z.looseObject({ name: z.string(), command: z.string() }))
    .optional()
    .catch(undefined),
  verifyFinal: z
    .array(z.looseObject({ name: z.string(), command: z.string() }))
    .optional()
    .catch(undefined),
  projects: z.array(z.unknown()).optional().catch(undefined),
  featuresDir: z.string().min(1).optional().catch(undefined),
  glossary: z.string().min(1).optional().catch(undefined),
  indexFile: z.string().min(1).optional().catch(undefined),
  limits: z
    .looseObject({
      sessionMinLeft: z.number().optional().catch(undefined),
      weeklyMinLeft: z.number().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  chimeOnFinish: z.boolean().optional().catch(undefined),
  chimeSilentBetween: SilentWindowSchema.nullable().optional().catch(undefined),
  improveAfterRun: z.boolean().optional().catch(undefined),
  improveEvery: z.number().int().positive().nullable().optional().catch(undefined),
});
export type Existing = z.infer<typeof ExistingSchema>;

function scriptsOf(repoRoot: string): Record<string, unknown> | null {
  const pkg = readJsonFile(join(repoRoot, 'package.json'));
  if (!pkg.ok || typeof pkg.value !== 'object' || pkg.value === null) return null;
  const scripts = 'scripts' in pkg.value ? pkg.value.scripts : {};
  return typeof scripts === 'object' && scripts !== null
    ? (scripts as Record<string, unknown>)
    : {};
}

const PRETTIER_CONFIG_FILES = [
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  '.prettierrc.yml',
  '.prettierrc.json5',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.mjs',
  '.prettierrc.ts',
  '.prettierrc.cts',
  '.prettierrc.mts',
  '.prettierrc.toml',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
  'prettier.config.ts',
  'prettier.config.cts',
  'prettier.config.mts',
];

function usesPrettier(repoRoot: string): boolean {
  if (PRETTIER_CONFIG_FILES.some((file) => existsSync(join(repoRoot, file)))) return true;
  const pkg = readJsonFile(join(repoRoot, 'package.json'));
  if (!pkg.ok || typeof pkg.value !== 'object' || pkg.value === null) return false;
  const record = pkg.value as Record<string, unknown>;
  return ['dependencies', 'devDependencies'].some((key) => {
    const deps = record[key];
    return typeof deps === 'object' && deps !== null && 'prettier' in deps;
  });
}

async function ignoredEnvFiles(repoRoot: string, run: ProcessRunner): Promise<string[]> {
  // `--directory` lists an ignored folder (node_modules/) once instead of every file in it.
  const result = await run(
    'git',
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: repoRoot },
  );
  if (result.code !== 0) return [];
  return result.stdout
    .split('\n')
    .filter((path) => path !== '' && !path.endsWith('/') && basename(path).startsWith('.env'))
    .sort();
}

export async function detectDefaults(
  repoRoot: string,
  run: ProcessRunner,
): Promise<ProjectDefaults> {
  const scripts = scriptsOf(repoRoot);
  const lock = LOCKFILES.find(({ file }) => existsSync(join(repoRoot, file)));
  const pm = lock?.pm ?? 'npm';
  const setup = lock?.setup ?? (scripts === null ? null : 'npm install');
  const envFiles = await ignoredEnvFiles(repoRoot, run);
  const prettier = usesPrettier(repoRoot);
  const found = { setup, envFiles, prettier };
  if (scripts === null) return { ...found, check: PLACEHOLDER_CHECK, checkFound: false };
  if ('check' in scripts) return { ...found, check: `${pm} run check`, checkFound: true };
  const guessed = GUESSED_SCRIPTS.filter((name) => name in scripts);
  if (guessed.length === 0) return { ...found, check: `${pm} run check`, checkFound: false };
  const check = guessed.map((name) => `${pm} run ${name}`).join(' && ');
  return { ...found, check, checkFound: true };
}

export function parseExisting(raw: unknown): Existing {
  const parsed = ExistingSchema.safeParse(raw);
  if (!parsed.success) return {};
  return parsed.data;
}

/** `--yes`, and the prefill of every question. */
export function defaultAnswers(defaults: ProjectDefaults, existing: Existing): WizardAnswers {
  const optional: Partial<WizardAnswers> = {};
  if (existing.verifyFinal !== undefined) optional.verifyFinal = existing.verifyFinal;
  if (existing.projects !== undefined) optional.projects = existing.projects;
  if (existing.featuresDir !== undefined) optional.featuresDir = existing.featuresDir;
  if (existing.glossary !== undefined) optional.glossary = existing.glossary;
  return {
    ...optional,
    plannedChanges: [],
    specsDir: existing.specsDir ?? DEFAULT_SPECS_DIR,
    worktree: existing.worktree ?? true,
    worktreeFiles: existing.worktreeFiles ?? [],
    setup: existing.setup === undefined ? defaults.setup : existing.setup,
    verify: existing.verify ?? [{ name: 'check', command: defaults.check }],
    limits: {
      sessionMinLeft: existing.limits?.sessionMinLeft ?? 15,
      weeklyMinLeft: existing.limits?.weeklyMinLeft ?? 5,
    },
    chimeOnFinish: existing.chimeOnFinish ?? false,
    chimeSilentBetween:
      existing.chimeSilentBetween === undefined
        ? DEFAULT_SILENT_WINDOW
        : existing.chimeSilentBetween,
    improveAfterRun: existing.improveAfterRun ?? false,
    improveEvery:
      existing.improveEvery === undefined ? DEFAULT_IMPROVE_EVERY : existing.improveEvery,
  };
}

export interface CheckResult {
  ok: boolean;
  durationMs: number;
  /** Last lines of the failed step's output. */
  tail: string[];
}

export async function runCheck(
  steps: readonly VerifyStep[],
  cwd: string,
  run: ProcessRunner,
): Promise<CheckResult> {
  let durationMs = 0;
  for (const step of steps) {
    const result = await runShell(step.command, { cwd }, run);
    durationMs += result.durationMs;
    if (result.code !== 0) {
      const lines = `${result.stdout}${result.stderr}`.trim().split('\n');
      return { ok: false, durationMs, tail: lines.slice(-CHECK_TAIL_LINES) };
    }
  }
  return { ok: true, durationMs, tail: [] };
}

/** The answers over the existing file: keys the wizard doesn't ask about stay as they were. */
export function mergeConfig(
  raw: Record<string, unknown> | null,
  answers: WizardAnswers,
): Record<string, unknown> {
  const base = raw ?? {};
  const limits =
    typeof base['limits'] === 'object' && base['limits'] !== null ? base['limits'] : {};
  const merged: Record<string, unknown> = {
    ...base,
    specsDir: answers.specsDir,
    worktree: answers.worktree,
    worktreeFiles: answers.worktreeFiles,
    setup: answers.setup,
    verify: answers.verify,
    limits: { ...limits, ...answers.limits },
  };
  if (answers.worktreeFiles.length === 0) delete merged['worktreeFiles'];
  if (answers.verifyFinal !== undefined) merged['verifyFinal'] = answers.verifyFinal;
  if (answers.projects !== undefined) merged['projects'] = answers.projects;
  // The last project removed in the wizard returns the repo to single-map mode.
  if (answers.projects?.length === 0) delete merged['projects'];
  if (answers.featuresDir !== undefined) merged['featuresDir'] = answers.featuresDir;
  if (answers.glossary !== undefined) merged['glossary'] = answers.glossary;
  writeAfterRunKeys(base, answers, merged);
  return merged;
}

/** IMD-9: a key is written only when it differs from the default or the file already has it. */
function writeAfterRunKeys(
  base: Record<string, unknown>,
  answers: WizardAnswers,
  merged: Record<string, unknown>,
): void {
  const keys: [string, unknown, unknown][] = [
    ['chimeOnFinish', answers.chimeOnFinish, false],
    ['chimeSilentBetween', answers.chimeSilentBetween, DEFAULT_SILENT_WINDOW],
    ['improveAfterRun', answers.improveAfterRun, false],
    ['improveEvery', answers.improveEvery, DEFAULT_IMPROVE_EVERY],
  ];
  for (const [key, value, fallback] of keys) {
    if (key in base || JSON.stringify(value) !== JSON.stringify(fallback)) merged[key] = value;
  }
}
