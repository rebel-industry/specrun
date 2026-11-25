import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedPrompter } from '../../../test/fakes/fakePrompter.js';
import { captureDeps, makeTempRepo, type CapturedDeps } from '../../../test/fixtures/specRepo.js';
import { PLACEHOLDER_CHECK } from '../configWizard.js';
import { createProgram } from '../program.js';

let dir: string;
beforeEach(() => {
  dir = makeTempRepo();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function init(...args: string[]): Promise<void> {
  await createProgram(captureDeps(dir)).parseAsync(['node', 'specrun', 'init', ...args]);
}

/** `init` in a terminal; returns the prompts it showed and its output. */
async function initInteractive(
  answers: readonly string[],
): Promise<{ prompts: string[]; deps: CapturedDeps }> {
  const scripted = createScriptedPrompter(answers);
  const deps: CapturedDeps = {
    ...captureDeps(dir),
    interactive: true,
    prompter: () => scripted.prompter,
  };
  await createProgram(deps).parseAsync(['node', 'specrun', 'init']);
  return { prompts: scripted.prompts, deps };
}

const read = (file: string): string => readFileSync(join(dir, file), 'utf8');
const config = (): Record<string, unknown> =>
  JSON.parse(read('specrun.config.json')) as Record<string, unknown>;
const writePackage = (scripts: Record<string, string>): void =>
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts }));

/** A real repository, for the `git ls-files` lookup of ignored `.env` files. */
function gitRepo(): void {
  rmSync(join(dir, '.git'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
}

describe('specrun init --yes', () => {
  it('joins the guessed scripts into one check and picks setup from the lockfile', async () => {
    writePackage({ test: 'vitest', typecheck: 'tsc', build: 'x' });
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
    await init('--yes');
    expect(config()).toEqual({
      specsDir: 'specrun/specs',
      worktree: true,
      setup: 'pnpm install --frozen-lockfile',
      verify: [{ name: 'check', command: 'pnpm run typecheck && pnpm run test' }],
      limits: { sessionMinLeft: 15, weeklyMinLeft: 5 },
    });
  });

  it('prefers a check script and npm ci with a package-lock', async () => {
    writePackage({ check: 'tsc && vitest', test: 'vitest' });
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    await init('--yes');
    expect(config()).toMatchObject({
      setup: 'npm ci',
      verify: [{ name: 'check', command: 'npm run check' }],
    });
  });

  it('writes a failing placeholder check without package.json', async () => {
    await init('--yes');
    expect(config()).toMatchObject({ setup: null, verify: [{ command: PLACEHOLDER_CHECK }] });
  });

  it('adds the ignore and attributes lines once', async () => {
    writeFileSync(join(dir, '.gitignore'), 'node_modules/');
    await init('--yes');
    await init('--yes', '--force');
    expect(read('.gitignore')).toBe('node_modules/\n.specrun/\n');
    expect(read('.gitattributes')).toBe('**/events.jsonl merge=union\n');
  });

  it('refuses to change a config without --force and keeps other keys with it', async () => {
    writeFileSync(join(dir, 'specrun.config.json'), '{"custom":true}');
    await expect(init('--yes')).rejects.toThrow(/already exists/);
    expect(read('specrun.config.json')).toBe('{"custom":true}');
    await init('--yes', '--force');
    // An existing config without the key keeps its specs where the schema default puts them.
    expect(config()).toMatchObject({ custom: true, specsDir: 'specrun/specs', worktree: true });
  });

  it('keeps existing projects and step projects without asking about them', async () => {
    const projects = [
      { name: 'billing-api', root: 'services/billing', summary: 'Invoices and payments' },
      { name: 'storefront', root: 'apps/storefront' },
    ];
    const verify = [{ name: 'check', command: 'npm run check', projects: ['billing-api'] }];
    writeFileSync(join(dir, 'specrun.config.json'), JSON.stringify({ verify, projects }));
    await init('--yes', '--force');
    expect(config()).toMatchObject({ verify, projects });
  });
});

describe('specrun init in a terminal', () => {
  it('asks in order, offers ignored .env files and tries the check', async () => {
    gitRepo();
    writePackage({ check: 'true' });
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    writeFileSync(join(dir, '.gitignore'), '.env*\n');
    writeFileSync(join(dir, '.env'), 'KEY=1\n');
    const { prompts, deps } = await initInteractive([
      'specs/',
      '',
      '',
      'npm install',
      '',
      '',
      '',
      '20',
      '',
      '',
    ]);

    expect(prompts).toEqual([
      'Folder with the specs [specrun/specs]: ',
      'Use a worktree [Y/n] ',
      'Copy ignored files into new worktrees (.env)? [Y/n] ',
      'Setup command for a new worktree (- for none) [npm ci]: ',
      expect.stringContaining('Choice [b]: '),
      'Feature map on? [y/N] ',
      'Glossary on? [y/N] ',
      'Wait before a task while the 5-hour window has less than … % left [15]: ',
      'Stop the run while the weekly window has less than … % left [5]: ',
      'Run the check now? [Y/n] ',
    ]);
    expect(deps.out.join('')).toContain('✔ check passed');
    expect(config()).toEqual({
      specsDir: 'specs',
      worktree: true,
      worktreeFiles: ['.env'],
      setup: 'npm install',
      verify: [{ name: 'check', command: 'npm run check' }],
      limits: { sessionMinLeft: 20, weeklyMinLeft: 5 },
    });
  });

  it('skips the worktree questions without a worktree and keeps the other keys', async () => {
    writeFileSync(
      join(dir, 'specrun.config.json'),
      JSON.stringify({
        specsDir: 'plans',
        models: { strong: 'opus' },
        setup: 'npm ci',
        verify: [
          { name: 'typecheck', command: 'npm run typecheck' },
          { name: 'test', command: 'npm test' },
        ],
        limits: { sessionMinLeft: 30 },
      }),
    );
    const { prompts, deps } = await initInteractive(['1', '', 'n', '2', '', '3', '', '', '']);

    expect(prompts.filter((p) => !p.startsWith('  1)'))).toEqual([
      'Folder with the specs [plans]: ',
      'Use a worktree [Y/n] ',
      expect.stringContaining('Choice [b]: '),
      'Wait before a task while the 5-hour window has less than … % left [30]: ',
      'Stop the run while the weekly window has less than … % left [5]: ',
    ]);
    expect(deps.out.join('')).toContain('Updated specrun.config.json');
    expect(config()).toEqual({
      specsDir: 'plans',
      models: { strong: 'opus' },
      worktree: false,
      setup: 'npm ci',
      verify: [
        { name: 'typecheck', command: 'npm run typecheck' },
        { name: 'test', command: 'npm test' },
      ],
      limits: { sessionMinLeft: 30, weeklyMinLeft: 5 },
    });
  });

  it('re-asks invalid percentages and offers to fix a failing check', async () => {
    writePackage({ check: 'x' });
    const { prompts, deps } = await initInteractive([
      '',
      'n',
      ...['e', '1', '', 'echo broken >&2; exit 2', '', 'b'],
      '',
      '',
      '150',
      '10',
      '',
      '',
      '',
      ...['e', '1', '', 'true', '', 'b'],
      '',
    ]);

    expect(prompts.filter((p) => p.startsWith('Wait before'))).toHaveLength(2);
    expect(prompts).toContain('Change the check command? [Y/n] ');
    expect(prompts.at(-1)).toBe('Run the check now? [Y/n] ');
    const out = deps.out.join('');
    expect(out).toContain('✖ check failed');
    expect(out).toContain('  broken');
    expect(out).toContain('✔ check passed');
    expect(config()).toMatchObject({
      verify: [{ name: 'check', command: 'true' }],
      limits: { sessionMinLeft: 10 },
    });
  });
});

describe('specrun init re-run menu', () => {
  const original = `${JSON.stringify(
    {
      specsDir: 'plans',
      models: { strong: 'opus' },
      worktree: false,
      setup: null,
      verify: [{ name: 'check', command: 'npm run check' }],
      limits: { sessionMinLeft: 30, weeklyMinLeft: 5, other: 1 },
    },
    null,
    2,
  )}\n`;

  it('edits only the picked section and keeps the rest', async () => {
    writeFileSync(join(dir, 'specrun.config.json'), original);
    const { prompts } = await initInteractive(['3', '40', '', '']);
    expect(prompts[0]).toContain('  3) Limits        30 % / 5 %');
    expect(prompts[0]).toMatch(/Choice \[5\]: $/);
    expect(config()).toEqual({
      ...(JSON.parse(original) as object),
      limits: { sessionMinLeft: 40, weeklyMinLeft: 5, other: 1 },
    });
  });

  it('writes nothing when the menu is cancelled', async () => {
    writeFileSync(join(dir, 'specrun.config.json'), original);
    const scripted = createScriptedPrompter(['3']);
    const deps: CapturedDeps = {
      ...captureDeps(dir),
      interactive: true,
      prompter: () => scripted.prompter,
    };
    await expect(createProgram(deps).parseAsync(['node', 'specrun', 'init'])).rejects.toThrow();
    expect(read('specrun.config.json')).toBe(original);
  });
});

describe('specrun init verify step editor', () => {
  const steps = [
    { name: 'typecheck', command: 'npm run typecheck' },
    { name: 'test', command: 'npm test', projects: ['api'] },
  ];
  const write = (extra: Record<string, unknown> = {}): string => {
    const content = `${JSON.stringify(
      {
        specsDir: 'plans',
        worktree: false,
        setup: null,
        verify: steps,
        limits: { sessionMinLeft: 30, weeklyMinLeft: 5 },
        ...extra,
      },
      null,
      2,
    )}\n`;
    writeFileSync(join(dir, 'specrun.config.json'), content);
    return content;
  };
  const projects = [
    { name: 'api', root: 'services/api' },
    { name: 'web', root: 'apps/web' },
  ];

  it('adds a final step, edits one and keeps the others equal', async () => {
    write({ projects });
    const { prompts } = await initInteractive([
      '2',
      ...['a', 'build', 'npm run build', 'web, nope', 'web', 'final'],
      ...['e', '1', '', 'tsc --noEmit', '-', ''],
      'b',
      '',
    ]);
    expect(prompts.filter((p) => p.startsWith('Projects')).length).toBe(3);
    expect(config()['verify']).toEqual([{ name: 'typecheck', command: 'tsc --noEmit' }, steps[1]]);
    expect(config()['verifyFinal']).toEqual([
      { name: 'build', command: 'npm run build', projects: ['web'] },
    ]);
  });

  it('removes with confirm, moves and switches a step to final', async () => {
    write();
    const { prompts } = await initInteractive([
      '2',
      ...['r', '1', 'n'],
      ...['m', '2', '1'],
      ...['e', '1', '', '', 'final'],
      'b',
      '',
    ]);
    expect(prompts).toContain('Remove step "typecheck"? [y/N] ');
    expect(config()['verify']).toEqual([steps[0]]);
    expect(config()['verifyFinal']).toEqual([steps[1]]);
  });

  it('asks for a per-task step when the last one is removed', async () => {
    write();
    const { deps } = await initInteractive([
      '2',
      ...['r', '1', 'y'],
      ...['r', '1', 'y'],
      'b',
      ...['lint', 'npm run lint', ''],
      'b',
      '',
    ]);
    expect(deps.out.join('')).toContain('At least one per-task step');
    expect(config()['verify']).toEqual([{ name: 'lint', command: 'npm run lint' }]);
  });
});

describe('specrun init docs switches', () => {
  const base = {
    specsDir: 'plans',
    worktree: false,
    setup: null,
    verify: [{ name: 'check', command: 'npm run check' }],
    limits: { sessionMinLeft: 30, weeklyMinLeft: 5 },
  };
  const writeConfig = (extra: Record<string, unknown> = {}): void =>
    writeFileSync(join(dir, 'specrun.config.json'), JSON.stringify({ ...base, ...extra }));
  const exists = (file: string): boolean => existsSync(join(dir, file));
  const putFile = (file: string, text: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };

  it('creates the map on Done only, writes the index and prints the hint', async () => {
    writeConfig();
    const scripted = createScriptedPrompter(['4', 'y', '', 'n']);
    const deps: CapturedDeps = {
      ...captureDeps(dir),
      interactive: true,
      prompter: () => scripted.prompter,
    };
    // Cancelled before Done: the scripted answers run out at the menu.
    await expect(createProgram(deps).parseAsync(['node', 'specrun', 'init'])).rejects.toThrow();
    expect(exists('specrun/features/README.md')).toBe(false);

    const second = await initInteractive(['4', 'y', '', 'n', '5']);
    const out = second.deps.out.join('');
    expect(out).toContain('→ will create specrun/features/README.md');
    expect(out).toContain('✔ created specrun/features/README.md');
    expect(out).toContain('✔ created specrun/INDEX.md');
    expect(out).toContain('next: bootstrap it with /specrun:feature-map in Claude Code');
    expect(read('specrun/features/README.md')).toMatch(/^# specrun-.* feature map/);
    expect(exists('specrun/INDEX.md')).toBe(true);
    expect(config()).not.toHaveProperty('featuresDir');
  });

  it('deletes an empty scaffold and its index without asking', async () => {
    writeConfig();
    await initInteractive(['4', 'y', '', 'n', '5']);
    expect(exists('specrun/INDEX.md')).toBe(true);
    const { prompts, deps } = await initInteractive(['4', 'n', 'n', '5']);
    expect(prompts.some((p) => p.startsWith('Delete them?'))).toBe(false);
    expect(exists('specrun/features')).toBe(false);
    expect(exists('specrun/INDEX.md')).toBe(false);
    expect(deps.out.join('')).toContain('✔ deleted specrun/features');
  });

  it('asks before deleting a map with docs and keeps it on No', async () => {
    writeConfig();
    await initInteractive(['4', 'y', '', 'n', '5']);
    putFile('specrun/features/cart/checkout.md', '---\nid: cart/checkout\n---\n');
    const { prompts, deps } = await initInteractive(['4', 'n', 'n', 'n', '5']);
    expect(prompts).toContain('Delete them? [y/N] ');
    expect(deps.out.join('')).toContain('specrun/features: README + 1 feature doc');
    expect(exists('specrun/features/cart/checkout.md')).toBe(true);
    expect(deps.out.join('')).not.toContain('✔ deleted');
  });

  it('writes a changed path to the config', async () => {
    writeConfig();
    await initInteractive(['4', 'y', 'docs/features', 'n', '5']);
    expect(config()['featuresDir']).toBe('docs/features');
    expect(exists('docs/features/README.md')).toBe(true);
  });

  it('creates a glossary with its hint', async () => {
    writeConfig();
    const { deps } = await initInteractive(['4', 'n', 'y', '', '5']);
    expect(read('specrun/GLOSSARY.md')).toContain('## Flagged ambiguities');
    expect(deps.out.join('')).toContain('next: add terms with /specrun:glossary in Claude Code');
  });
});
