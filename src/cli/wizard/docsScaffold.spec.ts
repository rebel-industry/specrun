import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'prettier';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SPECRUN_PRETTIER_STYLE } from '../../config/prettierStyle.js';
import { ConfigSchema } from '../../config/configSchema.js';
import { checkFeatureMap } from '../../features/checkFeatureMap.js';
import { loadFeatureMapAt } from '../../features/loadFeatureMap.js';
import {
  applyPlannedChanges,
  countGlossaryTerms,
  describeGlossaryContent,
  describeMapContent,
  renderEmptyGlossary,
  renderEmptyMap,
} from './docsScaffold.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (file: string, text: string): void => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), text);
};

describe('scaffolds follow the Prettier style (CTD-18)', () => {
  it.each([
    ['map', renderEmptyMap('billing-api')],
    ['glossary', renderEmptyGlossary('billing-api')],
  ])('leaves the empty %s unchanged', async (_name, markdown) => {
    expect(await format(markdown, { parser: 'markdown', ...SPECRUN_PRETTIER_STYLE })).toBe(
      markdown,
    );
  });
});

describe('empty map', () => {
  it('loads and passes checkFeatureMap without problems', () => {
    put('docs/features/README.md', renderEmptyMap('billing-api'));
    const map = loadFeatureMapAt(dir, 'docs/features');
    expect(map?.readme).toMatchObject({ mermaidBlocks: 1, nodes: [], rows: [] });
    const config = ConfigSchema.parse({ verify: [{ name: 't', command: 'true' }] });
    const problems = checkFeatureMap(map!, {
      repoRoot: dir,
      config,
      specTaskFeatures: [],
      knownSpecs: [],
      adrIds: [],
    });
    expect(problems).toEqual([]);
    expect(renderEmptyMap('billing-api')).toMatch(/^# billing-api feature map\n/);
  });
});

describe('content measuring', () => {
  it('counts feature docs and treats the scaffold as empty', () => {
    put('docs/features/README.md', renderEmptyMap('shop'));
    expect(describeMapContent(dir, 'docs/features')).toBeNull();
    put('docs/features/cart/checkout.md', '---\nid: cart/checkout\n---\n# Checkout\n');
    expect(describeMapContent(dir, 'docs/features')).toEqual({
      summary: 'docs/features: README + 1 feature doc',
      otherFiles: [],
    });
  });

  it('lists files that are neither README nor feature doc', () => {
    put('docs/features/README.md', renderEmptyMap('shop'));
    put('docs/features/cart/checkout.md', '---\nid: cart/checkout\n---\n# Checkout\n');
    put('docs/features/diagram.png', 'x');
    put('docs/features/notes/todo.txt', 'x');
    expect(describeMapContent(dir, 'docs/features')?.otherFiles).toEqual([
      'docs/features/diagram.png',
      'docs/features/notes/todo.txt',
    ]);
  });

  it('reports an empty scaffold with an extra file', () => {
    put('docs/features/README.md', renderEmptyMap('shop'));
    put('docs/features/diagram.png', 'x');
    expect(describeMapContent(dir, 'docs/features')).toEqual({
      summary: 'docs/features: README + 0 feature docs',
      otherFiles: ['docs/features/diagram.png'],
    });
  });

  it('counts glossary term entries only under Terms', () => {
    const text = `${renderEmptyGlossary('shop')}`.replace(
      '## Terms\n',
      '## Terms\n\n### Orders\n\n**Basket**:\nItems.\n\n**Order**:\nPaid basket.\n',
    );
    expect(countGlossaryTerms(renderEmptyGlossary('shop'))).toBe(0);
    expect(countGlossaryTerms(text)).toBe(2);
    put('GLOSSARY.md', text);
    expect(describeGlossaryContent(dir, 'GLOSSARY.md')).toBe('GLOSSARY.md: 2 terms');
    expect(describeGlossaryContent(dir, 'missing.md')).toBeNull();
  });
});

describe('applyPlannedChanges', () => {
  it('creates files with their folders and deletes recursively', () => {
    put('docs/features/cart/checkout.md', 'x');
    const applied: string[] = [];
    applyPlannedChanges(
      dir,
      [
        { kind: 'create', path: 'docs/GLOSSARY.md', content: 'glossary' },
        { kind: 'delete', path: 'docs/features' },
      ],
      (change) => applied.push(`${change.kind} ${change.path}`),
    );
    expect(readFileSync(join(dir, 'docs/GLOSSARY.md'), 'utf8')).toBe('glossary');
    expect(existsSync(join(dir, 'docs/features'))).toBe(false);
    expect(applied).toEqual(['create docs/GLOSSARY.md', 'delete docs/features']);
  });
});
