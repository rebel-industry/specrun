import { describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { specProjects, taskProjects } from './specProjects.js';

const config: Config = ConfigSchema.parse({
  verify: [{ name: 'test', command: 'npm test' }],
  projects: [
    { name: 'storefront', root: 'apps/storefront' },
    { name: 'billing', root: 'services/billing' },
    { name: 'inventory', root: 'services/inventory' },
  ],
});

describe('specProjects', () => {
  it("returns the spec's projects", () => {
    expect(specProjects({ projects: ['billing'] })).toEqual(['billing']);
  });

  it('returns null (all) without projects', () => {
    expect(specProjects({})).toBeNull();
    expect(specProjects({ projects: [] })).toBeNull();
  });
});

describe('taskProjects', () => {
  const spec = { projects: ['inventory', 'storefront', 'billing'] };

  it("prefers the task's own projects, in config order", () => {
    const task = { projects: ['inventory', 'storefront'], features: ['billing:invoices/pdf'] };
    expect(taskProjects(spec, task, config)).toEqual(['storefront', 'inventory']);
  });

  it('derives distinct projects from qualified features, ignoring local ones', () => {
    const task = {
      features: [
        'inventory:stock/levels',
        'cart/totals',
        'storefront:cart/totals',
        'inventory:stock/alerts',
      ],
    };
    expect(taskProjects(spec, task, config)).toEqual(['storefront', 'inventory']);
  });

  it("falls back to the spec's projects, in config order", () => {
    expect(taskProjects(spec, { features: ['cart/totals'] }, config)).toEqual([
      'storefront',
      'billing',
      'inventory',
    ]);
  });

  it('returns null (all) when neither task nor spec names projects', () => {
    expect(taskProjects({}, { projects: [], features: [] }, config)).toBeNull();
  });
});
