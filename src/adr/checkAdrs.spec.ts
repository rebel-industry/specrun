import { describe, expect, it } from 'vitest';
import type { AdrFrontmatter } from './adrSchema.js';
import { checkAdrs, type CheckAdrsInput } from './checkAdrs.js';
import type { AdrDoc, AdrSet } from './loadAdrs.js';

function adr(id: string, overrides: Partial<AdrFrontmatter> = {}): AdrDoc {
  return {
    path: `specrun/adr/${id}.md`,
    idFromPath: id,
    frontmatter: {
      id,
      title: `Use ${id}`,
      status: 'accepted',
      date: '2026-11-23',
      keywords: ['cache', 'feature map', 'memory'],
      specs: ['004-cache'],
      superseded_by: null,
      ...overrides,
    },
    sections: ['Context', 'Options considered', 'Decision', 'Consequences'],
  };
}

function messages(set: AdrSet, extra: Partial<CheckAdrsInput> = {}): string[] {
  return checkAdrs(set, { knownSpecs: ['004-cache'], specsDir: 'specrun/specs', ...extra }).map(
    (p) => `${p.level}|${p.path}|${p.message}`,
  );
}

function set(...adrs: AdrDoc[]): AdrSet {
  return { adrs, problems: [] };
}

describe('checkAdrs', () => {
  it('accepts a valid set including a supersession chain and a rejected ADR', () => {
    const out = messages(
      set(
        adr('cache-in-memory', { status: 'superseded', superseded_by: 'cache-on-disk' }),
        adr('cache-on-disk'),
        adr('cache-in-redis', { status: 'rejected' }),
        adr('cache-warmup', { status: 'proposed' }),
      ),
    );
    expect(out).toEqual([]);
  });

  it('starts with the problems of the loader', () => {
    const loaded: AdrSet = {
      adrs: [{ ...adr('broken'), frontmatter: null }],
      problems: [{ path: 'specrun/adr/broken.md', message: 'no YAML frontmatter', level: 'error' }],
    };
    expect(messages(loaded)).toEqual(['error|specrun/adr/broken.md|no YAML frontmatter']);
  });

  it('errors on superseded without superseded_by', () => {
    expect(messages(set(adr('cache-in-memory', { status: 'superseded' })))).toEqual([
      'error|specrun/adr/cache-in-memory.md|superseded_by: required when status is superseded',
    ]);
  });

  it('errors on superseded_by with another status', () => {
    const out = messages(
      set(adr('cache-in-memory', { superseded_by: 'cache-on-disk' }), adr('cache-on-disk')),
    );
    expect(out).toEqual([
      'error|specrun/adr/cache-in-memory.md|superseded_by: only allowed when status is superseded, not accepted',
    ]);
  });

  it('errors on superseded_by naming an unknown ADR', () => {
    const out = messages(
      set(adr('cache-in-memory', { status: 'superseded', superseded_by: 'cache-gone' })),
    );
    expect(out).toEqual([
      'error|specrun/adr/cache-in-memory.md|superseded_by: unknown ADR "cache-gone"',
    ]);
  });

  it('errors on superseded_by naming itself', () => {
    const out = messages(
      set(adr('cache-in-memory', { status: 'superseded', superseded_by: 'cache-in-memory' })),
    );
    expect(out).toEqual([
      'error|specrun/adr/cache-in-memory.md|superseded_by: an ADR cannot supersede itself',
    ]);
  });

  it('errors on superseded_by naming a rejected ADR', () => {
    const out = messages(
      set(
        adr('cache-in-memory', { status: 'superseded', superseded_by: 'cache-in-redis' }),
        adr('cache-in-redis', { status: 'rejected' }),
      ),
    );
    expect(out).toEqual([
      'error|specrun/adr/cache-in-memory.md|superseded_by: ADR "cache-in-redis" is rejected',
    ]);
  });

  it('errors on a proposed ADR with empty specs', () => {
    expect(messages(set(adr('cache-warmup', { status: 'proposed', specs: [] })))).toEqual([
      'error|specrun/adr/cache-warmup.md|specs: a proposed ADR names the spec that proposes it',
    ]);
  });

  it('accepts an accepted ADR with empty specs', () => {
    expect(messages(set(adr('cache-on-disk', { specs: [] })))).toEqual([]);
  });

  it('warns on a specs entry that is not a known spec', () => {
    const out = messages(set(adr('cache-on-disk', { specs: ['004-cache', '002-gone'] })), {
      specsDir: 'docs',
    });
    expect(out).toEqual([
      'warning|specrun/adr/cache-on-disk.md|specs: "002-gone" not found under docs/ or its archive',
    ]);
  });

  it('errors on an unknown project name', () => {
    const out = messages(set(adr('cache-in-memory', { projects: ['bro', 'tools'] })), {
      projects: ['bro', 'simulator'],
    });
    expect(out).toEqual(['error|specrun/adr/cache-in-memory.md|projects: unknown project "tools"']);
  });

  it('errors on projects in single-map mode', () => {
    expect(messages(set(adr('cache-in-memory', { projects: ['bro'] })))).toEqual([
      'error|specrun/adr/cache-in-memory.md|projects: no projects are configured',
    ]);
    expect(messages(set(adr('cache-on-disk', { projects: [] })))).toEqual([]);
  });
});
