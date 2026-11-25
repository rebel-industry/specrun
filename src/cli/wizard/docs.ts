import { basename, posix } from 'node:path';
import {
  DEFAULT_FEATURES_DIR,
  DEFAULT_GLOSSARY,
  ProjectSchema,
} from '../../config/configSchema.js';
import { projectPaths } from '../../config/projects.js';
import type { PlannedFileChange, WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';
import {
  describeGlossaryContent,
  describeMapContent,
  formatMapContent,
  type MapContent,
  mapExists,
  mapReadmePath,
  renderEmptyGlossary,
  renderEmptyMap,
} from './docsScaffold.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface DocsInput {
  prompter: Prompter;
  repoRoot: string;
  write: (text: string) => void;
}

interface Switch {
  /** Paths a planned change of this switch can have: the map's README and folder, or the file. */
  paths: readonly string[];
}

function featuresDirOf(answers: WizardAnswers): string {
  return posix.normalize(answers.featuresDir ?? DEFAULT_FEATURES_DIR).replace(/\/+$/, '');
}

function glossaryOf(answers: WizardAnswers): string {
  return answers.glossary ?? DEFAULT_GLOSSARY;
}

function plannedFor(answers: WizardAnswers, paths: readonly string[]): PlannedFileChange | null {
  return answers.plannedChanges.find((change) => paths.includes(change.path)) ?? null;
}

function mapSwitch(answers: WizardAnswers): Switch {
  const dir = featuresDirOf(answers);
  return { paths: [mapReadmePath(dir), dir] };
}

/** On = exists on disk, adjusted by what is planned for it. */
function isOn(answers: WizardAnswers, sw: Switch, onDisk: boolean): boolean {
  const planned = plannedFor(answers, sw.paths);
  return planned === null ? onDisk : planned.kind === 'create';
}

function dropPlanned(answers: WizardAnswers, sw: Switch): void {
  answers.plannedChanges = answers.plannedChanges.filter((c) => !sw.paths.includes(c.path));
}

function projectMapPaths(answers: WizardAnswers): string[] {
  return (answers.projects ?? []).flatMap((entry) => {
    const parsed = ProjectSchema.safeParse(entry);
    return parsed.success ? [projectPaths(parsed.data).featuresDir] : [];
  });
}

export function docsSummary(repoRoot: string, answers: WizardAnswers): string {
  const glossary = isOn(
    answers,
    { paths: [glossaryOf(answers)] },
    existsSync(join(repoRoot, glossaryOf(answers))),
  );
  const glossaryText = `glossary ${glossary ? 'on' : 'off'}`;
  if (answers.projects !== undefined && answers.projects.length > 0) {
    const maps = projectMapPaths(answers).filter((dir) => mapExists(repoRoot, dir)).length;
    return `${maps} ${maps === 1 ? 'map' : 'maps'} · ${glossaryText}`;
  }
  const map = isOn(answers, mapSwitch(answers), mapExists(repoRoot, featuresDirOf(answers)));
  return `feature map ${map ? 'on' : 'off'} · ${glossaryText}`;
}

/** Whether `Delete them?` may be skipped: nothing but the empty scaffold would go. */
async function confirmOff(input: DocsInput, content: string | MapContent | null): Promise<boolean> {
  if (content === null) return true;
  input.write(`${typeof content === 'string' ? content : formatMapContent(content)}\n`);
  return input.prompter.confirm('Delete them?', false);
}

function announce(input: DocsInput, change: PlannedFileChange): void {
  input.write(`→ will ${change.kind} ${change.path}\n`);
}

/** Stores a non-default path only when it differs or the config already names it. */
function rememberPath(
  current: string | undefined,
  path: string,
  fallback: string,
): string | undefined {
  return path !== fallback || current !== undefined ? path : undefined;
}

async function askMap(input: DocsInput, answers: WizardAnswers): Promise<void> {
  const { prompter, repoRoot } = input;
  const before = mapSwitch(answers);
  const wasOn = isOn(answers, before, mapExists(repoRoot, featuresDirOf(answers)));
  dropPlanned(answers, before);
  const on = await prompter.confirm('Feature map on?', wasOn);
  const dir = on
    ? await askPath(prompter, 'Feature map folder', featuresDirOf(answers))
    : featuresDirOf(answers);
  if (on) {
    const stored = rememberPath(answers.featuresDir, dir, DEFAULT_FEATURES_DIR);
    if (stored !== undefined) answers.featuresDir = stored;
  }
  const exists = mapExists(repoRoot, dir);
  if (on && !exists) {
    const change: PlannedFileChange = {
      kind: 'create',
      path: mapReadmePath(dir),
      content: renderEmptyMap(basename(repoRoot)),
    };
    answers.plannedChanges.push(change);
    announce(input, change);
  } else if (!on && exists && (await confirmOff(input, describeMapContent(repoRoot, dir)))) {
    const change: PlannedFileChange = { kind: 'delete', path: dir };
    answers.plannedChanges.push(change);
    announce(input, change);
  }
}

async function askPath(prompter: Prompter, question: string, fallback: string): Promise<string> {
  for (;;) {
    const answer = posix.normalize((await prompter.text(question, fallback)).replace(/\/+$/, ''));
    if (answer !== '' && answer !== '.') return answer;
  }
}

async function askGlossary(input: DocsInput, answers: WizardAnswers): Promise<void> {
  const { prompter, repoRoot } = input;
  const sw: Switch = { paths: [glossaryOf(answers)] };
  const wasOn = isOn(answers, sw, existsSync(join(repoRoot, glossaryOf(answers))));
  dropPlanned(answers, sw);
  const on = await prompter.confirm('Glossary on?', wasOn);
  const path = on
    ? await askPath(prompter, 'Glossary file', glossaryOf(answers))
    : glossaryOf(answers);
  if (on) {
    const stored = rememberPath(answers.glossary, path, DEFAULT_GLOSSARY);
    if (stored !== undefined) answers.glossary = stored;
  }
  const exists = existsSync(join(repoRoot, path));
  if (on && !exists) {
    const change: PlannedFileChange = {
      kind: 'create',
      path,
      content: renderEmptyGlossary(basename(repoRoot)),
    };
    answers.plannedChanges.push(change);
    announce(input, change);
  } else if (!on && exists && (await confirmOff(input, describeGlossaryContent(repoRoot, path)))) {
    const change: PlannedFileChange = { kind: 'delete', path };
    answers.plannedChanges.push(change);
    announce(input, change);
  }
}

/** Feature map and glossary switches (MRD-20); project maps are read-only here (changed in Projects). */
export async function askDocs(input: DocsInput, answers: WizardAnswers): Promise<void> {
  if (answers.projects !== undefined && answers.projects.length > 0) {
    for (const dir of projectMapPaths(answers)) {
      input.write(
        `Feature map ${mapExists(input.repoRoot, dir) ? 'on ' : 'off'} ${dir}  (change in Projects)\n`,
      );
    }
  } else {
    await askMap(input, answers);
  }
  await askGlossary(input, answers);
}
