import type { Command } from 'commander';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { writeIndex } from '../../index/syncIndex.js';
import type { CliDeps } from '../cliDeps.js';

export function register(program: Command, deps: CliDeps): void {
  program
    .command('index')
    .description('Write the index of features and decisions')
    .action(() => {
      const repoRoot = findRepoRoot(deps.cwd);
      const config = loadConfig(repoRoot);
      const written = writeIndex(repoRoot, config);
      if (written === null) {
        deps.stdout(
          `Nothing to index (${config.featuresDir}/ and ${config.adrDir}/ do not exist)\n`,
        );
        return;
      }
      const state = written.changed ? 'updated' : 'unchanged';
      deps.stdout(
        `${written.path}: ${String(written.features)} features, ${String(written.decisions)} decisions (${state})\n`,
      );
    });
}
