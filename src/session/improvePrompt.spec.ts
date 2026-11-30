import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PART_SEPARATOR } from './buildPrompt.js';
import {
  CODEBASE_DESIGN_PATH,
  EXPLORE_PATH,
  buildImprovePrompt,
  improveReminderPrompt,
  loadImprovePromptParts,
  type ImproveContext,
  type ImprovePromptParts,
} from './improvePrompt.js';

const PARTS: ImprovePromptParts = {
  protocol: '# How a specrun improve session works\n',
  explore: '# Explore\n\nScope before you scan.\n',
  design: '# Codebase Design\n\nDesign deep modules.\n',
};

const CONTEXT: ImproveContext = {
  specs: [
    {
      name: '007-accounts',
      title: 'Multiple Claude accounts',
      readmePath: 'docs/007-accounts/README.md',
      tasks: [
        {
          id: 'AC-1',
          title: 'Global accounts config',
          commit: '4be81f0c2a9d7e3b',
          files: ['src/accounts/globalConfig.ts', 'src/accounts/globalConfig.spec.ts'],
        },
      ],
      deviations: [],
    },
    {
      name: '008-improve',
      title: 'Improve: architecture sessions on finished specs',
      readmePath: 'docs/008-improve/README.md',
      tasks: [
        {
          id: 'IM-1',
          title: 'Improve events and config',
          commit: '91c3d5e7f0a2b4c6',
          files: ['src/events/eventSchema.ts'],
        },
      ],
      deviations: [
        {
          id: 'a1b2c3d4e5f6',
          task: 'EV-1',
          kind: 'ambiguity',
          what: 'stats.tokens is a single count',
          why: 'the brief lists one tokens field',
          question: {
            text: 'One total or split tokens?',
            options: ['one total', 'split'],
            chosen: 'one total',
          },
        },
        {
          id: '0f9e8d7c6b5a',
          task: 'EV-1',
          kind: 'test-trap',
          what: 'fake clock needed for the wait',
          why: 'real timers made the spec flaky',
          question: null,
        },
      ],
    },
  ],
};

describe('buildImprovePrompt', () => {
  const text = buildImprovePrompt(CONTEXT, PARTS);

  it('puts protocol, exploration guide and vocabulary first, then the context', () => {
    const sections = text.split(PART_SEPARATOR);
    expect(sections.slice(0, 3)).toEqual([
      PARTS.protocol.trim(),
      PARTS.explore.trim(),
      PARTS.design.trim(),
    ]);
    expect(sections[3]).toContain('# The run');
  });

  it('lists every spec with title and README, every task with commit and files', () => {
    expect(text).toContain('`007-accounts` — Multiple Claude accounts');
    expect(text).toContain('docs/008-improve/README.md');
    for (const spec of CONTEXT.specs) {
      for (const task of spec.tasks) {
        expect(text).toContain(`${task.id} ${task.title}`);
        expect(text).toContain(task.commit);
        for (const file of task.files) expect(text).toContain(file);
      }
    }
  });

  it('lists every deviation with id, kind, what, why and question', () => {
    expect(text).toContain(
      '- `a1b2c3d4e5f6` EV-1 [ambiguity] stats.tokens is a single count — the brief lists one tokens field',
    );
    expect(text).toContain('Q: One total or split tokens? → one total (over split)');
    expect(text).toContain('`0f9e8d7c6b5a` EV-1 [test-trap]');
  });

  it('says a spec without deviations has none', () => {
    const accounts = text.slice(text.indexOf('`007-accounts`'), text.indexOf('`008-improve` —'));
    expect(accounts).toContain('No deviations were reported.');
  });

  it('gives the changed code as a hint, not a limit', () => {
    expect(text).toContain('a hint, not a limit');
    expect(text).toContain("don't re-litigate");
  });
});

describe('loadImprovePromptParts', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'specrun-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds the shipped plugin files and strips their frontmatter', () => {
    const parts = loadImprovePromptParts();
    expect(parts.protocol).toContain('report_improvements');
    expect(parts.explore.startsWith('# Explore')).toBe(true);
    expect(parts.design.startsWith('---')).toBe(false);
    expect(parts.design).toContain('# Codebase Design');
    expect(parts.design).not.toContain('name: codebase-design');
    expect(EXPLORE_PATH).toMatch(/plugin\/skills\/improve-codebase-architecture\/EXPLORE\.md$/);
    expect(CODEBASE_DESIGN_PATH).toMatch(/plugin\/skills\/codebase-design\/SKILL\.md$/);
  });

  it('reads the given paths', () => {
    const write = (name: string, content: string): string => {
      const path = join(dir, name);
      writeFileSync(path, content);
      return path;
    };
    const parts = loadImprovePromptParts({
      protocol: write('protocol.md', 'Protocol text\n'),
      explore: write('EXPLORE.md', '---\nname: explore\n---\n# Explore here\n'),
      design: write('SKILL.md', '# Design without frontmatter\n'),
    });
    expect(parts).toEqual({
      protocol: 'Protocol text\n',
      explore: '# Explore here\n',
      design: '# Design without frontmatter\n',
    });
  });
});

describe('improveReminderPrompt', () => {
  it('asks for report_improvements, also with an empty list', () => {
    expect(improveReminderPrompt()).toContain('report_improvements');
    expect(improveReminderPrompt()).toContain('empty list');
  });
});
