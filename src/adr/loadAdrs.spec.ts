import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../config/configSchema.js';
import { loadAdrs } from './loadAdrs.js';

const config: Config = ConfigSchema.parse({ verify: [{ name: 'test', command: 'npm test' }] });

let repo: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'specrun-'));
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

function write(relative: string, content: string): void {
  const path = join(repo, 'specrun', 'adr', relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

const SECTIONS = ['Context', 'Options considered', 'Decision', 'Consequences'];

function frontmatterOf(id: string, overrides: Record<string, string> = {}): string {
  const fields: Record<string, string> = {
    id,
    title: 'Cache the feature map in memory per run',
    status: 'accepted',
    date: '2026-11-23',
    keywords: '[feature map, cache, performance]',
    specs: '[006-epics]',
    superseded_by: '',
    ...overrides,
  };
  return Object.entries(fields)
    .map(([key, value]) => `${key}: ${value}`.trimEnd())
    .join('\n');
}

function adr(
  id: string,
  options: { frontmatter?: string | null; sections?: string[] } = {},
): string {
  const frontmatter = options.frontmatter === undefined ? frontmatterOf(id) : options.frontmatter;
  const head = frontmatter === null ? [] : ['---', frontmatter, '---'];
  const body = (options.sections ?? SECTIONS).flatMap((section) => [
    `## ${section}`,
    '',
    'The loader reads every feature doc once per task.',
    '',
  ]);
  return [...head, `# ${id}`, '', ...body].join('\n');
}

function errorsOf(id: string, content: string): string[] {
  write(`${id}.md`, content);
  const set = loadAdrs(repo, config);
  expect(set?.problems.every((problem) => problem.level === 'error')).toBe(true);
  return set?.problems.map((problem) => problem.message) ?? [];
}

describe('loadAdrs', () => {
  it('returns null when adrDir does not exist', () => {
    expect(loadAdrs(repo, config)).toBeNull();
  });

  it('loads a valid ADR with every field, an unquoted date and an empty superseded_by', () => {
    write('cache-feature-map.md', adr('cache-feature-map'));

    const set = loadAdrs(repo, config);

    expect(set).toEqual({
      adrs: [
        {
          path: 'specrun/adr/cache-feature-map.md',
          idFromPath: 'cache-feature-map',
          frontmatter: {
            id: 'cache-feature-map',
            title: 'Cache the feature map in memory per run',
            status: 'accepted',
            date: '2026-11-23',
            keywords: ['feature map', 'cache', 'performance'],
            specs: ['006-epics'],
            superseded_by: null,
          },
          sections: SECTIONS,
        },
      ],
      problems: [],
    });
  });

  it('defaults specs to [] and superseded_by to null when the keys are absent', () => {
    const frontmatter = frontmatterOf('index-per-repo')
      .split('\n')
      .filter((line) => !/^(specs|superseded_by):/.test(line))
      .join('\n');
    write('index-per-repo.md', adr('index-per-repo', { frontmatter }));
    expect(loadAdrs(repo, config)?.adrs[0]?.frontmatter).toMatchObject({
      specs: [],
      superseded_by: null,
    });
  });

  it('normalises a quoted empty superseded_by to null', () => {
    const frontmatter = frontmatterOf('index-per-repo', { superseded_by: "''" });
    write('index-per-repo.md', adr('index-per-repo', { frontmatter }));
    expect(loadAdrs(repo, config)?.adrs[0]?.frontmatter?.superseded_by).toBeNull();
  });

  it('keeps a superseded_by id', () => {
    const frontmatter = frontmatterOf('index-per-repo', {
      status: 'superseded',
      superseded_by: 'index-per-spec',
    });
    write('index-per-repo.md', adr('index-per-repo', { frontmatter }));
    expect(loadAdrs(repo, config)?.adrs[0]?.frontmatter?.superseded_by).toBe('index-per-spec');
  });

  it('honours a custom adrDir and sorts ADRs by id', () => {
    for (const id of ['use-zod', 'append-only-events']) {
      mkdirSync(join(repo, 'docs', 'decisions'), { recursive: true });
      writeFileSync(join(repo, 'docs', 'decisions', `${id}.md`), adr(id));
    }
    const set = loadAdrs(repo, { ...config, adrDir: 'docs/decisions/' });
    expect(set?.adrs.map((doc) => doc.path)).toEqual([
      'docs/decisions/append-only-events.md',
      'docs/decisions/use-zod.md',
    ]);
  });

  it('reports a missing frontmatter', () => {
    expect(errorsOf('use-zod', adr('use-zod', { frontmatter: null }))).toEqual([
      'no YAML frontmatter (--- … ---)',
    ]);
  });

  it('reports broken YAML', () => {
    const messages = errorsOf('use-zod', adr('use-zod', { frontmatter: 'id: [unclosed' }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^frontmatter is not valid YAML/);
  });

  it('reports an unknown frontmatter key', () => {
    const frontmatter = `${frontmatterOf('use-zod')}\nowner: platform-team`;
    const messages = errorsOf('use-zod', adr('use-zod', { frontmatter }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^invalid frontmatter: .*owner/);
  });

  it('reports an invalid status', () => {
    const frontmatter = frontmatterOf('use-zod', { status: 'approved' });
    const messages = errorsOf('use-zod', adr('use-zod', { frontmatter }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^invalid frontmatter: status/);
  });

  it.each([
    ['2', '[schema, validation]'],
    ['9', '[a1, a2, a3, a4, a5, a6, a7, a8, a9]'],
  ])('reports %s keywords', (_count, keywords) => {
    const frontmatter = frontmatterOf('use-zod', { keywords });
    const messages = errorsOf('use-zod', adr('use-zod', { frontmatter }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^invalid frontmatter: keywords/);
  });

  it('reports an id that differs from the file name', () => {
    const frontmatter = frontmatterOf('use-valibot');
    expect(errorsOf('use-zod', adr('use-zod', { frontmatter }))).toEqual([
      'id "use-valibot" does not match the file name "use-zod.md"',
    ]);
  });

  it('reports a file name that is not a valid id', () => {
    const messages = errorsOf('0001-Use-Zod', adr('0001-Use-Zod'));
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatch(/^file name "0001-Use-Zod" is not a valid ADR id/);
    expect(messages[1]).toMatch(/^invalid frontmatter: id/);
  });

  it('reports a missing ## Decision', () => {
    const sections = SECTIONS.filter((section) => section !== 'Decision');
    expect(errorsOf('use-zod', adr('use-zod', { sections }))).toEqual([
      'missing section "## Decision"',
    ]);
  });

  it('reports sections out of order', () => {
    const sections = ['Context', 'Decision', 'Options considered', 'Consequences'];
    const messages = errorsOf('use-zod', adr('use-zod', { sections }));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^sections out of order/);
  });

  it('warns about files in subfolders and ignores README.md', () => {
    write('README.md', '# Decisions\n\nOne file per decision.\n');
    write('archive/use-zod.md', adr('use-zod'));
    write('append-only-events.md', adr('append-only-events'));

    const set = loadAdrs(repo, config);

    expect(set?.adrs.map((doc) => doc.idFromPath)).toEqual(['append-only-events']);
    expect(set?.problems).toEqual([
      {
        path: 'specrun/adr/archive/use-zod.md',
        message: 'not an ADR: ADRs live at <adrDir>/<id>.md',
        level: 'warning',
      },
    ]);
  });
});
