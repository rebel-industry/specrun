import { z } from 'zod';
import { ADR_ID_PATTERN } from '../adr/adrSchema.js';

/** Source of one kebab-case part (feature id parts, project names), without anchors. */
export const KEBAB = '[a-z0-9]+(?:-[a-z0-9]+)*';

/** One part of a feature id (`<area>` or `<name>`), kebab-case. */
export const FEATURE_ID_PART_PATTERN = new RegExp(`^${KEBAB}$`);

/** A feature id `<area>/<name>`, both parts kebab-case (FMD-1). */
export const FEATURE_ID_PATTERN = new RegExp(`^${KEBAB}/${KEBAB}$`);

const FeatureIdSchema = z.string().regex(FEATURE_ID_PATTERN, {
  message: 'feature id must be <area>/<name>, both kebab-case (e.g. board/fog-cells)',
});

/** MRD-3: `depends_on` takes local (`<area>/<name>`) and qualified (`<project>:<area>/<name>`) ids. */
const FEATURE_REFERENCE_PATTERN = new RegExp(`^(?:${KEBAB}:)?${KEBAB}/${KEBAB}$`);

const FeatureReferenceSchema = z.string().regex(FEATURE_REFERENCE_PATTERN, {
  message:
    'feature id must be <area>/<name> or <project>:<area>/<name>, all kebab-case (e.g. board/fog-cells)',
});

/** Repo-relative file or folder; globs are not expanded, so they are rejected. */
const RepoPathSchema = z
  .string()
  .min(1)
  .refine((path) => !/[*?[\]{}]/.test(path), { message: 'paths are files or folders, no globs' });

export const FeatureFrontmatterSchema = z.strictObject({
  id: FeatureIdSchema,
  title: z.string().min(1),
  status: z.enum(['draft', 'verified']),
  depends_on: z.array(FeatureReferenceSchema).default([]),
  code: z.array(RepoPathSchema).min(1),
  tests: z.array(RepoPathSchema).default([]),
  specs: z.array(z.string().min(1)).default([]),
  // Optional so existing maps stay valid; the check warns instead (IXD-7, IXD-8).
  keywords: z.array(z.string().min(1)).optional(),
  adrs: z
    .array(z.string().regex(ADR_ID_PATTERN, { message: 'ADR id must be a kebab-case slug' }))
    .default([]),
});
export type FeatureFrontmatter = z.infer<typeof FeatureFrontmatterSchema>;

/** Mermaid node id of a feature (FMD-3): `board/fog-cells` → `board_fog_cells`. */
export function nodeIdOf(id: string): string {
  return id.replace(/[/-]/g, '_');
}

/** `## ` sections every feature doc has, in this order (FMD-5). */
export const REQUIRED_SECTIONS = ['Purpose', 'Capabilities', 'Expectations'] as const;

/** `## ` sections a feature doc may add after the required ones, in this order (FMD-5). */
export const OPTIONAL_SECTIONS = ['Pitfalls', 'Out of scope'] as const;
