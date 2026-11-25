import { z } from 'zod';

/** An ADR id: kebab-case slug, equal to the file name; no numbers to keep (IXD-4). */
export const ADR_ID_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Lifecycle (IXD-5): proposed → accepted | rejected; accepted → superseded. */
export const ADR_STATUSES = ['proposed', 'accepted', 'rejected', 'superseded'] as const;
export type AdrStatus = (typeof ADR_STATUSES)[number];

const AdrIdSchema = z.string().regex(ADR_ID_PATTERN, {
  message: 'ADR id must be a kebab-case slug (e.g. cache-feature-map-in-memory)',
});

// The `yaml` default schema keeps an unquoted `2026-11-23` a string, so a string check suffices.
const DateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, {
  message: 'expected a YYYY-MM-DD date',
});

export const AdrFrontmatterSchema = z.strictObject({
  id: AdrIdSchema,
  /** Phrased as the decision; it is the ADR's summary in the index. */
  title: z.string().trim().min(1),
  status: z.enum(ADR_STATUSES),
  date: DateSchema,
  keywords: z.array(z.string().trim().min(1)).min(3).max(8),
  specs: z.array(z.string().min(1)).default([]),
  /**
   * MRD-9: the projects the ADR belongs to; absent or empty means global. Optional rather than
   * defaulted so ADRs without the key parse to the same object as before.
   */
  projects: z.array(z.string().min(1)).optional(),
  // Agents often leave the key in place with no value; both mean "not superseded".
  superseded_by: z
    .union([AdrIdSchema, z.literal('').transform(() => null), z.null()])
    .default(null),
});
export type AdrFrontmatter = z.infer<typeof AdrFrontmatterSchema>;

/** MRD-9: the projects an ADR is tagged with; untagged ADRs are global. */
export function adrProjects(frontmatter: AdrFrontmatter): readonly string[] {
  return frontmatter.projects ?? [];
}

/** `## ` sections every ADR has, in this order (IXD-4). */
export const ADR_SECTIONS = ['Context', 'Options considered', 'Decision', 'Consequences'] as const;
