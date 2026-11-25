import type { Config } from '../config/configSchema.js';
import { parseFeatureRef } from '../features/featureRef.js';
import type { Spec, SpecTask } from './specSchema.js';

/** The spec's projects, or null for all projects when it names none (MRD-5, MRD-6). */
export function specProjects(spec: Pick<Spec, 'projects'>): string[] | null {
  const projects = spec.projects ?? [];
  return projects.length > 0 ? projects : null;
}

/**
 * The task's own projects, else the projects of its qualified features, else the spec's, else
 * null for all (MRD-6). Lists follow config order; names the config lacks are dropped.
 */
export function taskProjects(
  spec: Pick<Spec, 'projects'>,
  task: Pick<SpecTask, 'projects' | 'features'>,
  config: Pick<Config, 'projects'>,
): string[] | null {
  const own = task.projects ?? [];
  if (own.length > 0) return inConfigOrder(own, config);
  // Unknown prefixes are the check's to report (MRD-3); they must not narrow the scope to nothing.
  const fromFeatures = inConfigOrder(
    (task.features ?? []).map((feature) => parseFeatureRef(feature)?.project ?? ''),
    config,
  );
  if (fromFeatures.length > 0) return fromFeatures;
  const ofSpec = specProjects(spec);
  return ofSpec === null ? null : inConfigOrder(ofSpec, config);
}

function inConfigOrder(names: readonly string[], config: Pick<Config, 'projects'>): string[] {
  const wanted = new Set(names);
  return config.projects.map((project) => project.name).filter((name) => wanted.has(name));
}
