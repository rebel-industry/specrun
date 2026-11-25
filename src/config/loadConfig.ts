import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { z } from 'zod';
import { SpecrunError } from '../errors.js';
import { ConfigSchema, type Config } from './configSchema.js';

export const CONFIG_FILE = 'specrun.config.json';

export interface LoadConfigDeps {
  homedir: () => string;
}

/** Walks up from `cwd` to the directory holding `.git` (a folder, or a file in worktrees). */
export function findRepoRoot(cwd: string): string {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new SpecrunError('repo-missing', `Not inside a git repository: ${cwd}`);
    }
    dir = parent;
  }
}

/** One `path: message` line per issue; used for every authored file specrun validates. */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map(String).join('.');
    return `${path === '' ? '(root)' : path}: ${issue.message}`;
  });
}

export function readJsonFile(
  path: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function loadConfig(repoRoot: string, deps: LoadConfigDeps = { homedir }): Config {
  const parsed = ConfigSchema.safeParse(readConfigValue(repoRoot));
  if (!parsed.success) throw invalidConfig(parsed.error);
  return expandHome(parsed.data, deps);
}

export interface LenientConfig {
  config: Config;
  /** Dotted paths of the keys this build doesn't know, e.g. `reviewDir` or `limits.extra`. */
  ignoredKeys: string[];
}

/**
 * For a config another (newer) specrun build has already accepted: keys this build doesn't know
 * are dropped instead of rejected, every other problem is still an error.
 */
export function loadConfigIgnoringUnknownKeys(
  repoRoot: string,
  deps: LoadConfigDeps = { homedir },
): LenientConfig {
  const value = readConfigValue(repoRoot);
  const first = ConfigSchema.safeParse(value);
  if (first.success) return { config: expandHome(first.data, deps), ignoredKeys: [] };
  const unknown = first.error.issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => [...issue.path.map(String), key])
      : [],
  );
  const pruned = structuredClone(value);
  for (const path of unknown) deleteAt(pruned, path);
  const second = ConfigSchema.safeParse(pruned);
  if (!second.success) throw invalidConfig(second.error);
  return {
    config: expandHome(second.data, deps),
    ignoredKeys: unknown.map((path) => path.join('.')).sort(),
  };
}

function readConfigValue(repoRoot: string): unknown {
  const path = join(repoRoot, CONFIG_FILE);
  if (!existsSync(path)) {
    throw new SpecrunError('config-missing', `${CONFIG_FILE} not found in ${repoRoot}`, [
      'run specrun init to create it',
    ]);
  }
  const json = readJsonFile(path);
  if (!json.ok) {
    throw new SpecrunError('config-invalid', `${CONFIG_FILE} is not valid JSON`, [json.error]);
  }
  return json.value;
}

function invalidConfig(error: z.ZodError): SpecrunError {
  return new SpecrunError('config-invalid', `${CONFIG_FILE} is invalid`, formatIssues(error));
}

function expandHome(config: Config, deps: LoadConfigDeps): Config {
  if (config.transcriptsDir.startsWith('~/')) {
    config.transcriptsDir = join(deps.homedir(), config.transcriptsDir.slice(2));
  }
  return config;
}

function deleteAt(value: unknown, path: readonly string[]): void {
  const key = path.at(-1);
  let target = value;
  for (const segment of path.slice(0, -1)) {
    if (typeof target !== 'object' || target === null) return;
    target = (target as Record<string, unknown>)[segment];
  }
  if (key !== undefined && typeof target === 'object' && target !== null) {
    Reflect.deleteProperty(target, key);
  }
}
