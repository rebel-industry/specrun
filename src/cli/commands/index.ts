import type { Command } from 'commander';
import { isProjectMode } from '../../config/projects.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { writeIndexes, type WrittenIndexFile } from '../../index/syncIndex.js';
import type { CliDeps } from '../cliDeps.js';

export function register(program: Command, deps: CliDeps): void {
  program
    .command('index')
    .description('Write the index of features and decisions')
    .action(() => {
      const repoRoot = findRepoRoot(deps.cwd);
      const config = loadConfig(repoRoot);
      const written = writeIndexes(repoRoot, config);
      if (written.length === 0) {
        const sources = isProjectMode(config)
          ? `no project has a feature map and ${config.adrDir}/ does not exist`
          : `${config.featuresDir}/ and ${config.adrDir}/ do not exist`;
        deps.stdout(`Nothing to index (${sources})\n`);
        return;
      }
      for (const index of written) deps.stdout(`${describeWritten(index)}\n`);
    });
}

function describeWritten(index: WrittenIndexFile): string {
  const state = index.changed ? 'updated' : 'unchanged';
  const decisions = `${String(index.decisions)} decisions`;
  const content =
    index.scope.kind === 'overview'
      ? `${String(index.scope.projects)} projects, ${decisions}`
      : `${String(index.features)} features, ${decisions}`;
  return `${index.path}: ${content} (${state})`;
}
