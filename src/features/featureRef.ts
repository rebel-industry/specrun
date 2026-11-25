import { FEATURE_ID_PATTERN, KEBAB } from './featureSchema.js';

/** A qualified feature id `<project>:<area>/<name>`, every part kebab-case (MRD-3). */
export const QUALIFIED_FEATURE_ID_PATTERN = new RegExp(`^(${KEBAB}):(${KEBAB}/${KEBAB})$`);

/** A feature reference: `project` is null for a local id (`<area>/<name>`). */
export interface FeatureRef {
  project: string | null;
  id: string;
}

/** Parses `bro:editor/classes` or `editor/classes`; anything else gives null. */
export function parseFeatureRef(reference: string): FeatureRef | null {
  if (FEATURE_ID_PATTERN.test(reference)) return { project: null, id: reference };
  const qualified = QUALIFIED_FEATURE_ID_PATTERN.exec(reference);
  const [, project, id] = qualified ?? [];
  return project !== undefined && id !== undefined ? { project, id } : null;
}
