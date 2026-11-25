import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { z } from 'zod';
import type { ProcessRunner } from '../process/run.js';

/** What the worktree's own specrun build says about its `specrun.config.json` (SRD-44). */
export type WorktreeBuildVerdict =
  | { kind: 'valid' }
  | { kind: 'invalid'; problems: string[] }
  /** Not a specrun checkout, or its build could not be run: the runner's own schema decides. */
  | { kind: 'unavailable' };

export type WorktreeConfigValidator = (worktree: string) => Promise<WorktreeBuildVerdict>;

const { name: OWN_PACKAGE } = createRequire(import.meta.url)('../../package.json') as {
  name: string;
};

const LOADER = 'src/config/loadConfig.ts';
const TIMEOUT_MS = 60_000;

const PackageSchema = z.object({ name: z.string() });

const VerdictSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), problems: z.array(z.string()) }),
]);

// Runs in the worktree with its own sources, so the schema is the one the spec branch defines.
const SCRIPT = `
import { loadConfig } from './${LOADER}';
try {
  loadConfig(process.cwd());
  console.log(JSON.stringify({ ok: true }));
} catch (error) {
  if (error?.name !== 'SpecrunError') throw error;
  console.log(JSON.stringify({ ok: false, problems: [error.summary, ...error.details] }));
}
`;

/** A checkout of specrun itself, whose sources and `tsx` can load its own config schema. */
export function isSelfHosted(worktree: string, ownPackage: string = OWN_PACKAGE): boolean {
  const manifest = join(worktree, 'package.json');
  if (!existsSync(manifest) || !existsSync(join(worktree, LOADER))) return false;
  if (!existsSync(join(worktree, 'node_modules', 'tsx'))) return false;
  try {
    const parsed = PackageSchema.safeParse(JSON.parse(readFileSync(manifest, 'utf8')));
    return parsed.success && parsed.data.name === ownPackage;
  } catch {
    return false;
  }
}

/**
 * SRD-44: a spec of specrun that adds a config key may set it in this repo's config, which the
 * running (older) build would reject. The worktree's build is the authority on its own config.
 */
export function worktreeBuildValidator(
  run: ProcessRunner,
  selfHosted: (worktree: string) => boolean = isSelfHosted,
): WorktreeConfigValidator {
  return async (worktree) => {
    if (!selfHosted(worktree)) return { kind: 'unavailable' };
    const result = await run(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', SCRIPT],
      { cwd: worktree, timeoutMs: TIMEOUT_MS },
    );
    if (result.code !== 0) return { kind: 'unavailable' };
    const last = result.stdout.trim().split('\n').at(-1) ?? '';
    try {
      const verdict = VerdictSchema.safeParse(JSON.parse(last));
      if (!verdict.success) return { kind: 'unavailable' };
      return verdict.data.ok
        ? { kind: 'valid' }
        : { kind: 'invalid', problems: verdict.data.problems };
    } catch {
      return { kind: 'unavailable' };
    }
  };
}
