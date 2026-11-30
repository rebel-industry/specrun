import { describe, expect, it } from 'vitest';
import { ConfigSchema, DEFAULT_SIZES, SizeSchema } from './configSchema.js';
import { formatIssues } from './loadConfig.js';

const verify = [{ name: 'test', command: 'npm test' }];

describe('ConfigSchema', () => {
  it('fills every default for a minimal config', () => {
    expect(ConfigSchema.parse({ verify })).toEqual({
      specsDir: 'specrun/specs',
      featuresDir: 'specrun/features',
      adrDir: 'specrun/adr',
      indexFile: 'specrun/INDEX.md',
      glossary: 'specrun/GLOSSARY.md',
      verify,
      verifyFinal: [],
      setup: null,
      worktree: true,
      worktreeFiles: [],
      models: { default: 'sonnet', strong: 'opus' },
      maxTurns: 150,
      verifyFixRounds: 2,
      transientRetries: 2,
      limits: { sessionMinLeft: 15, weeklyMinLeft: 5, accounts: {} },
      sizes: DEFAULT_SIZES,
      transcriptsDir: '~/.specrun/runs',
      commitTrailers: [],
      chimeOnFinish: false,
      chimeSilentBetween: { from: '00:00', to: '08:00' },
      improveEvery: 10,
      improveAfterRun: false,
      tagOnClose: true,
      projects: [],
    });
  });

  it('accepts improveEvery as a positive integer or null and rejects other values', () => {
    expect(ConfigSchema.parse({ verify, improveEvery: 25 }).improveEvery).toBe(25);
    expect(ConfigSchema.parse({ verify, improveEvery: null }).improveEvery).toBeNull();
    for (const improveEvery of [0, -1, 1.5]) {
      expect(ConfigSchema.safeParse({ verify, improveEvery }).success).toBe(false);
    }
    expect(ConfigSchema.parse({ verify, improveAfterRun: true }).improveAfterRun).toBe(true);
  });

  it('accepts a silent window as HH:MM or null and rejects other times', () => {
    const window = { from: '22:30', to: '07:00' };
    expect(ConfigSchema.parse({ verify, chimeSilentBetween: window }).chimeSilentBetween).toEqual(
      window,
    );
    expect(ConfigSchema.parse({ verify, chimeSilentBetween: null }).chimeSilentBetween).toBeNull();
    for (const from of ['24:00', '7:00', '07:60', 'noon']) {
      expect(
        ConfigSchema.safeParse({ verify, chimeSilentBetween: { from, to: '08:00' } }).success,
      ).toBe(false);
    }
  });

  it('keeps the remaining defaults of a partially overridden nested object', () => {
    const config = ConfigSchema.parse({
      verify,
      models: { strong: 'claude-opus-5-5' },
      sizes: { M: { turns: [5, 8], usd: 0.5 } },
    });
    expect(config.models).toEqual({ default: 'sonnet', strong: 'claude-opus-5-5' });
    expect(config.sizes).toEqual({ ...DEFAULT_SIZES, M: { turns: [5, 8], usd: 0.5 } });
  });

  it('accepts a custom featuresDir and rejects an empty one', () => {
    expect(ConfigSchema.parse({ verify, featuresDir: 'spec/features' }).featuresDir).toBe(
      'spec/features',
    );
    expect(ConfigSchema.safeParse({ verify, featuresDir: '' }).success).toBe(false);
  });

  it('rejects unknown keys, also nested ones', () => {
    expect(ConfigSchema.safeParse({ verify, verifyRounds: 3 }).success).toBe(false);
    expect(ConfigSchema.safeParse({ verify, models: { fast: 'haiku' } }).success).toBe(false);
  });

  it('defaults limits.accounts to {} and parses a partial override', () => {
    expect(ConfigSchema.parse({ verify, limits: { sessionMinLeft: 20 } }).limits.accounts).toEqual(
      {},
    );
    const config = ConfigSchema.parse({
      verify,
      limits: { accounts: { lorem: { weeklyMinLeft: 2 } } },
    });
    expect(config.limits).toEqual({
      sessionMinLeft: 15,
      weeklyMinLeft: 5,
      accounts: { lorem: { weeklyMinLeft: 2 } },
    });
  });

  it('rejects an unknown key or an out-of-range value inside an account override', () => {
    const parse = (override: unknown): boolean =>
      ConfigSchema.safeParse({ verify, limits: { accounts: { lorem: override } } }).success;
    expect(parse({ sessionMin: 10 })).toBe(false);
    expect(parse({ sessionMinLeft: 101 })).toBe(false);
  });

  it('requires at least one verify step', () => {
    expect(ConfigSchema.safeParse({}).success).toBe(false);
    expect(ConfigSchema.safeParse({ verify: [] }).success).toBe(false);
  });
});

describe('ConfigSchema projects', () => {
  const billing = { name: 'billing-api', root: 'services/billing' };
  const storefront = { name: 'storefront', root: 'apps/storefront' };

  /** The `path: message` lines of a rejected config. */
  function issues(config: Record<string, unknown>): string[] {
    const parsed = ConfigSchema.safeParse({ verify, ...config });
    if (parsed.success) throw new Error('expected the config to be rejected');
    return formatIssues(parsed.error);
  }

  it('accepts projects with nested roots and step projects naming them', () => {
    const config = ConfigSchema.parse({
      verify: [{ name: 'test', command: 'npm test', projects: ['billing-api'] }],
      verifyFinal: [{ name: 'e2e', command: 'npm run e2e', projects: ['billing-invoices'] }],
      projects: [billing, { name: 'billing-invoices', root: 'services/billing/invoices' }],
    });
    expect(config.projects).toHaveLength(2);
    expect(config.verify[0]?.projects).toEqual(['billing-api']);
  });

  it('rejects a name that is not kebab-case', () => {
    expect(issues({ projects: [{ name: 'Billing_API', root: 'services/billing' }] })).toEqual([
      'projects.0.name: expected a kebab-case name',
    ]);
  });

  it('rejects a duplicate name', () => {
    expect(issues({ projects: [billing, { ...storefront, name: 'billing-api' }] })).toEqual([
      'projects.1.name: duplicate name billing-api',
    ]);
  });

  it('rejects a featuresDir that resolves to another project one', () => {
    expect(
      issues({
        projects: [billing, { ...storefront, featuresDir: 'services/billing/specrun/features/' }],
      }),
    ).toEqual(['projects.1.featuresDir: duplicate featuresDir services/billing/specrun/features']);
  });

  it('rejects a duplicate indexFile', () => {
    expect(
      issues({
        projects: [
          { ...billing, indexFile: 'docs/INDEX.md' },
          { ...storefront, indexFile: './docs/INDEX.md' },
        ],
      }),
    ).toEqual(['projects.1.indexFile: duplicate indexFile docs/INDEX.md']);
  });

  it('rejects a project indexFile equal to the root indexFile', () => {
    expect(issues({ projects: [{ ...billing, indexFile: 'specrun/INDEX.md' }] })).toEqual([
      'projects.0.indexFile: specrun/INDEX.md is the root indexFile',
    ]);
  });

  it('rejects a step naming an unknown project', () => {
    expect(
      issues({
        projects: [billing],
        verifyFinal: [{ name: 'e2e', command: 'npm run e2e', projects: ['checkout'] }],
      }),
    ).toEqual(['verifyFinal.0.projects.0: unknown project checkout']);
  });

  it('rejects step projects in single-map mode', () => {
    expect(
      issues({ verify: [{ name: 'test', command: 'npm test', projects: ['billing-api'] }] }),
    ).toEqual(['verify.0.projects: no projects are configured']);
  });

  it('rejects empty step projects and unknown project keys', () => {
    expect(
      ConfigSchema.safeParse({
        verify: [{ name: 'test', command: 'npm test', projects: [] }],
        projects: [billing],
      }).success,
    ).toBe(false);
    expect(
      ConfigSchema.safeParse({ verify, projects: [{ ...billing, owner: 'payments' }] }).success,
    ).toBe(false);
  });
});

describe('SizeSchema', () => {
  it('accepts min equal to max', () => {
    expect(SizeSchema.parse({ turns: [10, 10], usd: 1 })).toEqual({ turns: [10, 10], usd: 1 });
  });

  it('rejects turns with min > max', () => {
    expect(SizeSchema.safeParse({ turns: [30, 20], usd: 1 }).success).toBe(false);
  });

  it('rejects a non-positive usd', () => {
    expect(SizeSchema.safeParse({ turns: [10, 20], usd: 0 }).success).toBe(false);
  });

  it('accepts compactAt from 100 000 to 1 000 000 only', () => {
    const size = { turns: [10, 20], usd: 1 };
    expect(SizeSchema.safeParse({ ...size, compactAt: 100_000 }).success).toBe(true);
    expect(SizeSchema.safeParse({ ...size, compactAt: 1_000_000 }).success).toBe(true);
    expect(SizeSchema.safeParse({ ...size, compactAt: 99_999 }).success).toBe(false);
    expect(SizeSchema.safeParse({ ...size, compactAt: 1_000_001 }).success).toBe(false);
  });
});

describe('sizes compactAt (CTD-5)', () => {
  const verify = [{ name: 'check', command: 'npm run check' }];

  it('compacts XL at 150 000 by default and no other size', () => {
    const { sizes } = ConfigSchema.parse({ verify });
    expect(sizes.XL.compactAt).toBe(150_000);
    for (const size of ['XS', 'S', 'M', 'L'] as const)
      expect(sizes[size].compactAt).toBeUndefined();
  });

  it('drops the default when XL is overridden without the key', () => {
    const { sizes } = ConfigSchema.parse({ verify, sizes: { XL: { turns: [70, 130], usd: 5 } } });
    expect(sizes.XL).toEqual({ turns: [70, 130], usd: 5 });
  });
});
