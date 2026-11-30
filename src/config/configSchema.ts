import { z } from 'zod';
import { normalizeRepoPath, projectPaths } from './projects.js';

/** Smallest to largest; stats list sizes in this order. */
export const SIZE_NAMES = ['XS', 'S', 'M', 'L', 'XL'] as const;
export type SizeName = (typeof SIZE_NAMES)[number];

const TurnsSchema = z.tuple([z.number().int().nonnegative(), z.number().int().positive()]);

export const SizeSchema = z.strictObject({
  turns: TurnsSchema.refine(([min, max]) => min <= max, { message: 'min must be ≤ max' }),
  usd: z.number().positive(),
  /** CTD-5: compaction window; the SDK compacts some 20–35k tokens before the context reaches it; unset: never. */
  compactAt: z.number().int().min(100_000).max(1_000_000).optional(),
});
export type Size = z.infer<typeof SizeSchema>;

export const DEFAULT_SIZES: Readonly<Record<SizeName, Size>> = {
  XS: { turns: [5, 15], usd: 0.3 },
  S: { turns: [10, 25], usd: 0.6 },
  M: { turns: [20, 45], usd: 1.2 },
  L: { turns: [40, 70], usd: 2.5 },
  XL: { turns: [60, 110], usd: 4.5, compactAt: 150_000 },
};

/** Kept under one `specrun/` folder so the feature map never sits among the specs (`run --all`). */
export const DEFAULT_SPECS_DIR = 'specrun/specs';
export const DEFAULT_FEATURES_DIR = 'specrun/features';
export const DEFAULT_GLOSSARY = 'specrun/GLOSSARY.md';
export const DEFAULT_ADR_DIR = 'specrun/adr';
export const DEFAULT_INDEX_FILE = 'specrun/INDEX.md';

const VerifyStepSchema = z.strictObject({
  name: z.string().min(1),
  command: z.string().min(1),
  /** MRD-7: the projects this step belongs to; unset means every project. */
  projects: z.array(z.string().min(1)).min(1).optional(),
});

/** MRD-1: one project of a monorepo; paths are repo-relative, see `resolveProjects`. */
export const ProjectSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'expected a kebab-case name' }),
  root: z.string().min(1),
  summary: z.string().min(1).optional(),
  /** Default `<root>/specrun/features`. */
  featuresDir: z.string().min(1).optional(),
  /** Default `<root>/specrun/INDEX.md`. */
  indexFile: z.string().min(1).optional(),
});
export type Project = z.infer<typeof ProjectSchema>;
type VerifyStep = z.infer<typeof VerifyStepSchema>;

const ModelsSchema = z.strictObject({
  default: z.string().min(1).default('sonnet'),
  strong: z.string().min(1).default('opus'),
});

const PercentSchema = z.number().min(0).max(100);

/** Per-account override of the limits; unset fields fall back to the next level (MAD-3). */
export const AccountLimitsSchema = z.strictObject({
  sessionMinLeft: PercentSchema.optional(),
  weeklyMinLeft: PercentSchema.optional(),
});

/** The limits of one account after merging every level. */
export type AccountLimits = { sessionMinLeft: number; weeklyMinLeft: number };

const LimitsSchema = z.strictObject({
  sessionMinLeft: PercentSchema.default(15),
  weeklyMinLeft: PercentSchema.default(5),
  /** Account name → override; names come from `~/.specrun/config.json`. */
  accounts: z.record(z.string(), AccountLimitsSchema).default({}),
});

const SizesSchema = z.strictObject({
  XS: SizeSchema.default(DEFAULT_SIZES.XS),
  S: SizeSchema.default(DEFAULT_SIZES.S),
  M: SizeSchema.default(DEFAULT_SIZES.M),
  L: SizeSchema.default(DEFAULT_SIZES.L),
  XL: SizeSchema.default(DEFAULT_SIZES.XL),
});

const ClockTimeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'expected a time as HH:MM' });

/** Local time; `from` after `to` spans midnight. */
export const SilentWindowSchema = z.strictObject({ from: ClockTimeSchema, to: ClockTimeSchema });

export type SilentWindow = z.infer<typeof SilentWindowSchema>;
export const DEFAULT_SILENT_WINDOW: SilentWindow = { from: '00:00', to: '08:00' };
export const DEFAULT_IMPROVE_EVERY = 10;

// Nested objects use `prefault({})` so a partial override (e.g. only `models.strong`) keeps the
// remaining defaults.
export const ConfigSchema = z
  .strictObject({
    specsDir: z.string().min(1).default(DEFAULT_SPECS_DIR),
    /** Repo-relative feature map folder; when it doesn't exist every feature-map step is skipped. */
    featuresDir: z.string().min(1).default(DEFAULT_FEATURES_DIR),
    /** Repo-relative ADR folder (`<id>.md` per decision); when it doesn't exist the repo has no ADRs. */
    adrDir: z.string().min(1).default(DEFAULT_ADR_DIR),
    /** Repo-relative generated index of features and ADRs; written by specrun, never by hand. */
    indexFile: z.string().min(1).default(DEFAULT_INDEX_FILE),
    /** Repo-relative domain glossary maintained by the plugin skills; specrun itself never reads it. */
    glossary: z.string().min(1).default(DEFAULT_GLOSSARY),
    verify: z.array(VerifyStepSchema).min(1),
    /** Extra steps (e.g. the full test suite) after the spec's last task and after a merge. */
    verifyFinal: z.array(VerifyStepSchema).default([]),
    setup: z.string().min(1).nullable().default(null),
    /** false: run in the main checkout on the spec branch (needs a clean tree, no setup). */
    worktree: z.boolean().default(true),
    /** Ignored files (e.g. `.env`) copied from the main checkout into a new worktree. */
    worktreeFiles: z.array(z.string().min(1)).default([]),
    models: ModelsSchema.prefault({}),
    maxTurns: z.number().int().positive().default(150),
    verifyFixRounds: z.number().int().nonnegative().default(2),
    /** RBD-13: how often a transient session error is retried per task and run. */
    transientRetries: z.number().int().nonnegative().default(2),
    limits: LimitsSchema.prefault({}),
    sizes: SizesSchema.prefault({}),
    transcriptsDir: z.string().min(1).default('~/.specrun/runs'),
    commitTrailers: z.array(z.string().min(1)).default([]),
    /** Repeat a sound when a run ends until a key is pressed; `run --chime` / `--no-chime` win. */
    chimeOnFinish: z.boolean().default(false),
    /** No chime when a run ends in this window; null: always. */
    chimeSilentBetween: SilentWindowSchema.nullable().default({ from: '00:00', to: '08:00' }),
    /** IMD-7: offer an improve session every this many committed tasks; null: never offer. */
    improveEvery: z.number().int().positive().nullable().default(10),
    /** IMD-7: start an improve session after every run, as `run --improve` does. */
    improveAfterRun: z.boolean().default(false),
    /** TGD-6: tag the merge commit of every close `spec/<spec>`; false: merge commit only. */
    tagOnClose: z.boolean().default(true),
    /** MRD-1: `[]` is single-map mode (one feature map for the repo), otherwise project mode. */
    projects: z.array(ProjectSchema).default([]),
  })
  .superRefine((config, ctx) => {
    checkProjects(config.projects, config.indexFile, ctx);
    checkStepProjects(config, ctx);
  });
export type Config = z.infer<typeof ConfigSchema>;

function checkProjects(
  projects: readonly Project[],
  rootIndexFile: string,
  ctx: z.RefinementCtx,
): void {
  const rootIndex = normalizeRepoPath(rootIndexFile);
  const seen = {
    name: new Set<string>(),
    featuresDir: new Set<string>(),
    indexFile: new Set<string>(),
  };
  projects.forEach((project, i) => {
    const paths = projectPaths(project);
    const values = { name: project.name, ...paths };
    for (const key of ['name', 'featuresDir', 'indexFile'] as const) {
      if (seen[key].has(values[key])) {
        ctx.addIssue({
          code: 'custom',
          path: ['projects', i, key],
          message: `duplicate ${key} ${values[key]}`,
        });
      }
      seen[key].add(values[key]);
    }
    if (paths.indexFile === rootIndex) {
      ctx.addIssue({
        code: 'custom',
        path: ['projects', i, 'indexFile'],
        message: `${paths.indexFile} is the root indexFile`,
      });
    }
  });
}

function checkStepProjects(
  config: {
    projects: readonly Project[];
    verify: readonly VerifyStep[];
    verifyFinal: readonly VerifyStep[];
  },
  ctx: z.RefinementCtx,
): void {
  const names = new Set(config.projects.map((project) => project.name));
  for (const key of ['verify', 'verifyFinal'] as const) {
    config[key].forEach((step, i) => {
      if (step.projects === undefined) return;
      if (names.size === 0) {
        ctx.addIssue({
          code: 'custom',
          path: [key, i, 'projects'],
          message: 'no projects are configured',
        });
        return;
      }
      step.projects.forEach((name, j) => {
        if (!names.has(name)) {
          ctx.addIssue({
            code: 'custom',
            path: [key, i, 'projects', j],
            message: `unknown project ${name}`,
          });
        }
      });
    });
  }
}
