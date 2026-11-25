import type { Command } from 'commander';
import { runRepoCheck } from '../../check/repoCheck.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import type { CliDeps } from '../cliDeps.js';

export function runCheck(deps: CliDeps): void {
  const repoRoot = findRepoRoot(deps.cwd);
  const config = loadConfig(repoRoot);
  const result = runRepoCheck(repoRoot, config);
  if (result === null) {
    deps.stdout(
      `No feature map or ADRs (${config.featuresDir}/ and ${config.adrDir}/ do not exist)\n`,
    );
    return;
  }
  const errors = result.problems.filter((p) => p.level === 'error');
  const warnings = result.problems.filter((p) => p.level === 'warning');
  for (const p of [...errors, ...warnings]) {
    deps.stdout(`${p.level === 'warning' ? 'warning: ' : ''}${p.path}: ${p.message}\n`);
  }
  if (errors.length === 0 && warnings.length === 0) {
    deps.stdout(
      `OK — ${String(result.features)} features, ${String(result.adrs)} ADRs, index up to date\n`,
    );
  } else {
    deps.stdout(`${String(errors.length)} errors, ${String(warnings.length)} warnings\n`);
  }
  if (errors.length > 0) process.exitCode = 1;
}

export function register(program: Command, deps: CliDeps): void {
  program
    .command('check')
    .description('Validate the feature map, ADRs and index')
    .action(() => runCheck(deps));
}
