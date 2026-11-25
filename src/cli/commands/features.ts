import type { Command } from 'commander';
import type { CliDeps } from '../cliDeps.js';
import { runCheck } from './check.js';

export function register(program: Command, deps: CliDeps): void {
  const features = program.command('features').description('Work with the feature map');
  features
    .command('check')
    .description('Alias of `specrun check`: validate the feature map, ADRs and index')
    .action(() => runCheck(deps));
}
