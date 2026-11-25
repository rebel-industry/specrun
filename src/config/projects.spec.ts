import { describe, expect, it } from 'vitest';
import { isProjectMode, normalizeRepoPath, resolveProjects } from './projects.js';

describe('resolveProjects', () => {
  it('derives featuresDir and indexFile from the root', () => {
    expect(
      resolveProjects({ projects: [{ name: 'billing-api', root: 'services/billing/' }] }),
    ).toEqual([
      {
        name: 'billing-api',
        root: 'services/billing',
        summary: null,
        featuresDir: 'services/billing/specrun/features',
        indexFile: 'services/billing/specrun/INDEX.md',
      },
    ]);
  });

  it('lets explicit paths and the summary win, normalized', () => {
    const [project] = resolveProjects({
      projects: [
        {
          name: 'storefront',
          root: 'apps/storefront',
          summary: 'Customer-facing shop',
          featuresDir: 'docs\\storefront\\features\\',
          indexFile: './docs/storefront/INDEX.md',
        },
      ],
    });
    expect(project).toEqual({
      name: 'storefront',
      root: 'apps/storefront',
      summary: 'Customer-facing shop',
      featuresDir: 'docs/storefront/features',
      indexFile: 'docs/storefront/INDEX.md',
    });
  });

  it('keeps the config order', () => {
    const names = resolveProjects({
      projects: [
        { name: 'storefront', root: 'apps/storefront' },
        { name: 'billing-api', root: 'services/billing' },
        { name: 'admin', root: 'apps/admin' },
      ],
    }).map((project) => project.name);
    expect(names).toEqual(['storefront', 'billing-api', 'admin']);
  });
});

describe('isProjectMode', () => {
  it('is false without projects and true with one', () => {
    expect(isProjectMode({ projects: [] })).toBe(false);
    expect(isProjectMode({ projects: [{ name: 'admin', root: 'apps/admin' }] })).toBe(true);
  });
});

describe('normalizeRepoPath', () => {
  it('uses forward slashes and drops trailing slashes and ./', () => {
    expect(normalizeRepoPath('.\\apps\\admin\\')).toBe('apps/admin');
    expect(normalizeRepoPath('apps//admin/')).toBe('apps/admin');
  });
});
