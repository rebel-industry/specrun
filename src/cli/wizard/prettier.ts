import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { ProjectSchema } from '../../config/configSchema.js';
import { resolveProjects } from '../../config/projects.js';
import { SPECRUN_PRETTIER_STYLE } from '../../config/prettierStyle.js';
import type { PlannedFileChange, WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';

export const PRETTIERRC = '.prettierrc';
export const PRETTIERIGNORE = '.prettierignore';

export interface PrettierInput {
  prompter: Prompter;
  repoRoot: string;
  write: (text: string) => void;
}

export function specrunPrettierrc(): string {
  return `${JSON.stringify(SPECRUN_PRETTIER_STYLE, null, 2)}\n`;
}

function isPrettierChange(change: PlannedFileChange): boolean {
  return change.kind === 'prettierrc' || change.kind === 'ignore';
}

/** The `.prettierrc` in specsDir carries the style already (or something else, to warn about). */
function existingRc(repoRoot: string, specsDir: string): string | null {
  const file = join(repoRoot, specsDir, PRETTIERRC);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

function sameStyle(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      JSON.stringify(parsed, Object.keys(SPECRUN_PRETTIER_STYLE).sort()) ===
      JSON.stringify(SPECRUN_PRETTIER_STYLE, Object.keys(SPECRUN_PRETTIER_STYLE).sort())
    );
  } catch {
    return false;
  }
}

/** Index files of the wizard's projects; entries that are not valid projects are skipped. */
function projectIndexFiles(answers: WizardAnswers): string[] {
  const projects = (answers.projects ?? []).flatMap((entry) => {
    const parsed = ProjectSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  return resolveProjects({ projects }).map((project) => project.indexFile);
}

function allIndexFiles(answers: WizardAnswers, indexFile: string): string[] {
  return [...new Set([indexFile, ...projectIndexFiles(answers)])];
}

/** Generated index files outside specsDir, which a Prettier ignore of specsDir does not cover. */
function outsideFiles(answers: WizardAnswers, indexFile: string): string[] {
  const specs = posix.normalize(answers.specsDir).replace(/\/+$/, '');
  return allIndexFiles(answers, indexFile).filter(
    (file) => !posix.normalize(file).startsWith(`${specs}/`),
  );
}

export function prettierSummary(answers: WizardAnswers): string {
  const change = answers.plannedChanges.find(isPrettierChange);
  if (change === undefined) return 'unchanged';
  return change.kind === 'prettierrc' ? 'specrun style in specsDir' : 'specsDir ignored';
}

/** CTD-18: asked once when the repo uses Prettier; the answer is a planned change. */
export async function askPrettier(
  input: PrettierInput,
  answers: WizardAnswers,
  indexFile: string,
): Promise<void> {
  const { prompter, repoRoot, write } = input;
  answers.plannedChanges = answers.plannedChanges.filter((change) => !isPrettierChange(change));
  const specsDir = posix.normalize(answers.specsDir).replace(/\/+$/, '');
  const choice = await prompter.choose(
    'Prettier formats the documents specrun generates. How should it treat them?',
    [
      { key: '1', label: `Write ${specsDir}/${PRETTIERRC} with specrun's style (recommended)` },
      { key: '2', label: `Add ${specsDir}/ to .prettierignore` },
      { key: '3', label: 'Leave Prettier alone' },
    ],
    '1',
  );
  if (choice === '1') {
    const current = existingRc(repoRoot, specsDir);
    if (current === null) {
      answers.plannedChanges.push({
        kind: 'prettierrc',
        path: posix.join(specsDir, PRETTIERRC),
        content: specrunPrettierrc(),
      });
    } else if (!sameStyle(current)) {
      write(
        `! ${specsDir}/${PRETTIERRC} exists and differs from specrun's style ` +
          `${JSON.stringify(SPECRUN_PRETTIER_STYLE)} — kept as it is.\n`,
      );
    }
  } else if (choice === '2') {
    answers.plannedChanges.push({
      kind: 'ignore',
      path: PRETTIERIGNORE,
      lines: [`${specsDir}/`, ...outsideFiles(answers, indexFile)],
    });
    return;
  }
  const files = allIndexFiles(answers, indexFile);
  write(`${[...files, 'the scaffolds'].join(', ')}: formatted with your Prettier config.\n`);
}
