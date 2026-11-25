import type { Command } from 'commander';
import { runRepoCheck, type CheckGroup, type CheckPart } from '../../check/repoCheck.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { isProjectMode } from '../../config/projects.js';
import type { Problem } from '../../features/markdown.js';
import type { CliDeps } from '../cliDeps.js';

export function runCheck(deps: CliDeps): void {
  const repoRoot = findRepoRoot(deps.cwd);
  const config = loadConfig(repoRoot);
  const result = runRepoCheck(repoRoot, config);
  if (result === null) {
    deps.stdout(
      isProjectMode(config)
        ? `No feature maps or ADRs (no project has a feature folder and ${config.adrDir}/ does not exist)\n`
        : `No feature map or ADRs (${config.featuresDir}/ and ${config.adrDir}/ do not exist)\n`,
    );
    return;
  }
  const errors = result.problems.filter((p) => p.level === 'error');
  const warnings = result.problems.filter((p) => p.level === 'warning');
  if (result.groups !== undefined) {
    deps.stdout(renderGroups(result.groups));
  } else {
    for (const p of [...errors, ...warnings]) deps.stdout(`${prefix(p)}${p.path}: ${p.message}\n`);
  }
  deps.stdout(closingLine(result.features, result.adrs, errors.length, warnings.length));
  if (errors.length > 0) process.exitCode = 1;
}

/** MRD-30: both modes close identically. */
function closingLine(features: number, adrs: number, errors: number, warnings: number): string {
  if (errors === 0 && warnings === 0) {
    return `OK — ${String(features)} features, ${String(adrs)} ADRs, index up to date\n`;
  }
  return `${String(errors)} errors, ${String(warnings)} warnings\n`;
}

function prefix(problem: Problem): string {
  return problem.level === 'warning' ? 'warning: ' : '';
}

function count(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? '' : 's'}`;
}

/** MRD-14: a status line per group, then its problems grouped by file. */
function renderGroups(groups: CheckGroup[]): string {
  // The root index line is not aligned with the others (MRD-14 mockup).
  const width = Math.max(0, ...groups.filter((g) => g.kind !== 'index').map((g) => g.label.length));
  return groups
    .map((group) => {
      const status = group.parts.map(partStatus).join(' · ');
      const problems = group.parts.flatMap((part) =>
        part.status === 'checked' ? part.problems : [],
      );
      return `${group.label.padEnd(width)} ${status}\n${renderProblems(problems)}`;
    })
    .join('');
}

function partStatus(part: CheckPart): string {
  if (part.status === 'skipped') return part.note;
  const errors = part.problems.filter((p) => p.level === 'error').length;
  const warnings = part.problems.length - errors;
  const counts = [
    ...(errors > 0 ? [count(errors, 'error')] : []),
    ...(warnings > 0 ? [count(warnings, 'warning')] : []),
  ].join(', ');
  if (part.name === null) return counts === '' ? 'ok' : counts;
  return counts === '' ? `${part.name} ok` : `${part.name}: ${counts}`;
}

/** Errors before warnings; each file once, its messages indented below it. */
function renderProblems(problems: Problem[]): string {
  const sorted = [
    ...problems.filter((p) => p.level === 'error'),
    ...problems.filter((p) => p.level === 'warning'),
  ];
  const paths = [...new Set(sorted.map((p) => p.path))];
  return paths
    .map((path) => {
      const lines = sorted
        .filter((p) => p.path === path)
        .map((p) => `    ${prefix(p)}${p.message}\n`);
      return `  ${path}\n${lines.join('')}`;
    })
    .join('');
}

export function register(program: Command, deps: CliDeps): void {
  program
    .command('check')
    .description('Validate the feature map, ADRs and index')
    .action(() => runCheck(deps));
}
