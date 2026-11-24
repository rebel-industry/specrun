import type { Config } from './configSchema.js';

/** What a task changed in `specrun.config.json` (SRD-41); verify step names, `(final)` for `verifyFinal`. */
export interface ConfigDiff {
  addedSteps: string[];
  removedSteps: string[];
  changedSteps: string[];
  setupChanged: boolean;
  /** Other top-level keys whose value changed. */
  otherKeys: string[];
}

const STEP_KEYS = new Set<string>(['verify', 'verifyFinal', 'setup']);

function stepCommands(config: Config): Map<string, string> {
  return new Map([
    ...config.verify.map((step): [string, string] => [step.name, step.command]),
    ...config.verifyFinal.map((step): [string, string] => [`${step.name} (final)`, step.command]),
  ]);
}

export function diffConfig(before: Config, after: Config): ConfigDiff {
  const was = stepCommands(before);
  const now = stepCommands(after);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return {
    addedSteps: [...now.keys()].filter((name) => !was.has(name)),
    removedSteps: [...was.keys()].filter((name) => !now.has(name)),
    changedSteps: [...now]
      .filter(([name, cmd]) => was.has(name) && was.get(name) !== cmd)
      .map(([n]) => n),
    setupChanged: before.setup !== after.setup,
    otherKeys: [...keys].filter(
      (key) =>
        !STEP_KEYS.has(key) &&
        JSON.stringify(before[key as keyof Config]) !== JSON.stringify(after[key as keyof Config]),
    ),
  };
}

export function isEmptyDiff(diff: ConfigDiff): boolean {
  return (
    diff.addedSteps.length === 0 &&
    diff.removedSteps.length === 0 &&
    diff.changedSteps.length === 0 &&
    !diff.setupChanged &&
    diff.otherKeys.length === 0
  );
}

/** One line per kind of change, for commit bodies and the log. */
export function describeDiff(diff: ConfigDiff): string[] {
  const list = (label: string, names: readonly string[]): string[] =>
    names.length === 0 ? [] : [`${label}: ${names.join(', ')}`];
  return [
    ...list('verify steps added', diff.addedSteps),
    ...list('verify steps removed', diff.removedSteps),
    ...list('verify steps changed', diff.changedSteps),
    ...(diff.setupChanged ? ['setup changed'] : []),
    ...list('other keys changed', diff.otherKeys),
  ];
}
