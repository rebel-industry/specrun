import { isShelved, readArchivedHistories, type History } from '../archive/history.js';
import type { Config } from '../config/configSchema.js';
import { SpecrunError } from '../errors.js';
import { readEvents } from '../events/eventStore.js';
import { deriveState } from '../events/taskState.js';
import { listSpecs, loadSpec, NO_PROJECTS_CONFIGURED } from '../spec/loadSpec.js';
import type { SpecInput } from '../stats/aggregate.js';
import { specWorkspace } from '../workspace/specWorkspace.js';

export interface RunHistory {
  inputs: SpecInput[];
  /** Archived specs (`specrun archive`): only what their `history.json` kept. */
  archived: History[];
}

/** Names of the archived specs that were shelved, not merged (SRD-35). */
export function shelvedSpecs(history: RunHistory): string[] {
  return history.archived.filter(isShelved).map((h) => h.spec);
}

/** MRD-13: `--project` needs project mode and a configured name. */
export function assertKnownProject(config: Config, project: string): void {
  if (config.projects.length === 0) {
    throw new SpecrunError('spec-invalid', NO_PROJECTS_CONFIGURED);
  }
  if (!config.projects.some((p) => p.name === project)) {
    throw new SpecrunError('spec-invalid', `Unknown project "${project}"`, [
      `configured: ${config.projects.map((p) => p.name).join(', ')}`,
    ]);
  }
}

/** Names of the active and archived specs whose projects include `project` (MRD-13). */
export function specsOfProject(
  repoRoot: string,
  config: Config,
  project: string,
  archived: readonly History[] = readArchivedHistories(repoRoot, config),
): string[] {
  assertKnownProject(config, project);
  const live = listSpecs(repoRoot, config).filter((name) => {
    const { spec } = loadSpec(specWorkspace({ repoRoot, config }, name).path, config, name);
    return (spec.projects ?? []).includes(project);
  });
  const old = archived.filter((h) => h.projects.includes(project)).map((h) => h.spec);
  return [...new Set([...live, ...old])].sort();
}

/** Like `loadSpecInputs`, plus archived specs: all of them, or the named ones. */
export function loadRunHistory(
  repoRoot: string,
  config: Config,
  requested: readonly string[],
  project?: string,
): RunHistory {
  const all = readArchivedHistories(repoRoot, config);
  let names = requested;
  let archived = all;
  if (project !== undefined) {
    // An empty match must stay empty: an empty name list would mean all specs.
    const matching = specsOfProject(repoRoot, config, project, all);
    names = matching.filter((name) => requested.length === 0 || requested.includes(name));
    if (names.length === 0) return { inputs: [], archived: [] };
  }
  if (names.length === 0) return { inputs: loadSpecInputs(repoRoot, config, []), archived };
  const known = new Set(listSpecs(repoRoot, config));
  const archivedNames = new Set(archived.map((h) => h.spec));
  // A name only in the archive must not reach loadSpecInputs, which rejects it.
  const live = names.filter((name) => known.has(name) || !archivedNames.has(name));
  return {
    inputs: live.length === 0 ? [] : loadSpecInputs(repoRoot, config, live),
    archived: archived.filter((h) => names.includes(h.spec)),
  };
}

/** Named specs, or all specs of the repo when none are named; events come from the worktree first. */
export function loadSpecInputs(
  repoRoot: string,
  config: Config,
  names: readonly string[],
): SpecInput[] {
  const known = listSpecs(repoRoot, config);
  const selected = names.length > 0 ? names : known;
  return selected.map((name) => {
    const files = specWorkspace({ repoRoot, config }, name);
    if (!known.includes(name) && files.worktree === null) {
      throw new SpecrunError('spec-missing', `Spec "${name}" not found`);
    }
    const { spec } = loadSpec(files.path, config, name);
    const events = readEvents(files.eventsFile).events;
    return { name, spec, state: deriveState(spec, events), events };
  });
}
