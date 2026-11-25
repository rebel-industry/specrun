import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { parse } from 'yaml';
import { ProjectSchema, type Project } from '../../config/configSchema.js';
import { normalizeRepoPath, projectPaths } from '../../config/projects.js';
import { listSpecs, SPEC_FILE } from '../../spec/loadSpec.js';
import type { VerifyStep } from '../../verify/verify.js';
import type { PlannedFileChange, WizardAnswers } from '../configWizard.js';
import type { Prompter } from '../prompter.js';
import { detectCandidates, proposeSteps } from './detectProjects.js';
import {
  describeMapContent,
  formatMapContent,
  mapExists,
  mapReadmePath,
  renderEmptyMap,
} from './docsScaffold.js';
import { askStep } from './verify.js';

export interface ProjectsInput {
  prompter: Prompter;
  repoRoot: string;
  write: (text: string) => void;
}

const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NO_SUMMARY = '-';
const OTHER_FOLDER = 'Other folder';

/** The valid project entries of the answers; invalid hand-edited ones are left untouched. */
function projectsOf(answers: WizardAnswers): Project[] {
  return (answers.projects ?? []).flatMap((entry) => {
    const parsed = ProjectSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

export function projectsSummary(answers: WizardAnswers): string {
  const names = projectsOf(answers).map((project) => project.name);
  return names.length === 0 ? 'none' : names.join(', ');
}

export function toKebabCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function mapPaths(featuresDir: string): string[] {
  return [mapReadmePath(featuresDir), featuresDir];
}

function dropPlanned(answers: WizardAnswers, featuresDir: string): void {
  const paths = mapPaths(featuresDir);
  answers.plannedChanges = answers.plannedChanges.filter((c) => !paths.includes(c.path));
}

function mapIsOn(repoRoot: string, answers: WizardAnswers, featuresDir: string): boolean {
  const planned = answers.plannedChanges.find((c) => mapPaths(featuresDir).includes(c.path));
  return planned === undefined ? mapExists(repoRoot, featuresDir) : planned.kind === 'create';
}

async function askName(
  input: ProjectsInput,
  taken: readonly string[],
  fallback: string,
): Promise<string> {
  for (;;) {
    const name = await input.prompter.text('Name', fallback);
    if (!NAME_PATTERN.test(name)) {
      input.write('A name is kebab-case: lowercase letters and digits joined by "-".\n');
    } else if (taken.includes(name)) {
      input.write(`The name "${name}" is already used by another project.\n`);
    } else return name;
  }
}

async function askOtherRoot(input: ProjectsInput, fallback: string): Promise<string> {
  for (;;) {
    const answer = normalizeRepoPath(await input.prompter.text('Project folder', fallback));
    const outside = isAbsolute(answer) || answer === '.' || answer.startsWith('..');
    const isFolder =
      !outside &&
      existsSync(join(input.repoRoot, answer)) &&
      statSync(join(input.repoRoot, answer)).isDirectory();
    if (isFolder) return answer;
    input.write(
      outside
        ? 'The folder must be inside the repo, below its root.\n'
        : `${answer} is not an existing folder.\n`,
    );
  }
}

async function askRoot(
  input: ProjectsInput,
  existingRoots: readonly string[],
  current?: string,
): Promise<string> {
  if (current !== undefined) return askOtherRoot(input, current);
  const candidates = detectCandidates(input.repoRoot, existingRoots);
  if (candidates.length === 0) return askOtherRoot(input, '');
  input.write('Found folders with a project file:\n');
  const options = [
    ...candidates.map((c, i) => ({ key: String(i + 1), label: `${c.root}  (${c.file})` })),
    { key: String(candidates.length + 1), label: OTHER_FOLDER },
  ];
  const choice = await input.prompter.choose('Choice', options, '1');
  const picked = candidates[Number(choice) - 1];
  return picked === undefined ? askOtherRoot(input, '') : picked.root;
}

async function askMap(
  input: ProjectsInput,
  answers: WizardAnswers,
  project: { name: string; root: string },
  previousDir: string | null,
): Promise<string | undefined> {
  const { prompter, repoRoot, write } = input;
  const derived = projectPaths({ root: project.root }).featuresDir;
  const current = previousDir ?? derived;
  if (previousDir !== null) dropPlanned(answers, previousDir);
  const wasOn = previousDir === null ? true : mapIsOn(repoRoot, answers, previousDir);
  if (!(await prompter.confirm(`Feature map for ${project.name}?`, wasOn))) {
    if (previousDir !== null && mapExists(repoRoot, previousDir)) {
      const content = describeMapContent(repoRoot, previousDir);
      if (content !== null) write(`${formatMapContent(content)}\n`);
      if (content === null || (await prompter.confirm('Delete them?', false))) {
        answers.plannedChanges.push({ kind: 'delete', path: previousDir });
        write(`  → will delete ${previousDir}\n`);
      }
    }
    return undefined;
  }
  const dir = normalizeRepoPath(await prompter.text('  Folder', current));
  if (!mapExists(repoRoot, dir)) {
    const change: PlannedFileChange = {
      kind: 'create',
      path: mapReadmePath(dir),
      content: renderEmptyMap(project.name),
    };
    answers.plannedChanges.push(change);
    write(`  → will create ${change.path}\n`);
  }
  return dir === derived ? undefined : dir;
}

async function askSteps(
  input: ProjectsInput,
  answers: WizardAnswers,
  project: { name: string; root: string },
  fallback: boolean,
): Promise<void> {
  const { prompter, repoRoot } = input;
  if (!(await prompter.confirm(`Add verify steps for ${project.name}?`, fallback))) return;
  const proposals = proposeSteps(repoRoot, project.root);
  for (let i = 0; ; i += 1) {
    const proposal = proposals[i];
    const draft = await askStep(prompter, [], {
      step: {
        name: `${project.name}-${proposal?.script ?? 'test'}`,
        command: proposal?.command ?? '',
        projects: [project.name],
      },
      scope: 'task',
    });
    if (draft.scope === 'task') answers.verify.push(draft.step);
    else answers.verifyFinal = [...(answers.verifyFinal ?? []), draft.step];
    if (!(await prompter.confirm(`Another step for ${project.name}?`, false))) return;
  }
}

/** Specs whose `projects` (spec or task level) name the project; unreadable specs are skipped. */
function specsNaming(repoRoot: string, answers: WizardAnswers, name: string): string[] {
  return listSpecs(repoRoot, answers).filter((spec) => {
    try {
      const doc: unknown = parse(
        readFileSync(join(repoRoot, answers.specsDir, spec, SPEC_FILE), 'utf8'),
      );
      return namesOf(doc).includes(name);
    } catch {
      return false;
    }
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function namesOf(doc: unknown): string[] {
  if (typeof doc !== 'object' || doc === null) return [];
  const record = doc as Record<string, unknown>;
  const tasks = Array.isArray(record['tasks']) ? (record['tasks'] as unknown[]) : [];
  return [
    ...stringList(record['projects']),
    ...tasks.flatMap((task) =>
      typeof task === 'object' && task !== null
        ? stringList((task as Record<string, unknown>)['projects'])
        : [],
    ),
  ];
}

function warnSpecs(input: ProjectsInput, answers: WizardAnswers, name: string): void {
  const specs = specsNaming(input.repoRoot, answers, name);
  if (specs.length > 0) {
    input.write(
      `specs still naming ${name}: ${specs.join(', ')} — they fail to load until edited\n`,
    );
  }
}

/** Renames (`to` set) or drops the project in the steps; orphaned steps are offered for removal. */
async function retagSteps(
  prompter: Prompter,
  answers: WizardAnswers,
  name: string,
  to: string | null,
): Promise<void> {
  const orphaned = new Set<VerifyStep>();
  const retag = (step: VerifyStep): VerifyStep => {
    if (step.projects === undefined || !step.projects.includes(name)) return step;
    const projects = step.projects.flatMap((p) => (p !== name ? [p] : to === null ? [] : [to]));
    const { projects: _dropped, ...rest } = step;
    if (projects.length > 0) return { ...rest, projects };
    // Without projects a step would run for every project, so the user decides.
    orphaned.add(rest);
    return rest;
  };
  const task = answers.verify.map(retag);
  const final = answers.verifyFinal?.map(retag);
  const drop = new Set<VerifyStep>();
  for (const step of orphaned) {
    if (await prompter.confirm(`Remove step "${step.name}" too?`, true)) drop.add(step);
  }
  answers.verify = task.filter((step) => !drop.has(step));
  if (final !== undefined) answers.verifyFinal = final.filter((step) => !drop.has(step));
}

async function addProject(input: ProjectsInput, answers: WizardAnswers): Promise<void> {
  const projects = projectsOf(answers);
  const root = await askRoot(
    input,
    projects.map((p) => normalizeRepoPath(p.root)),
  );
  const name = await askName(
    input,
    projects.map((p) => p.name),
    toKebabCase(basename(root)),
  );
  const summary = await input.prompter.text('Summary (- for none)', NO_SUMMARY);
  const entry: Project = { name, root };
  if (summary !== NO_SUMMARY && summary !== '') entry.summary = summary;
  const featuresDir = await askMap(input, answers, entry, null);
  if (featuresDir !== undefined) entry.featuresDir = featuresDir;
  answers.projects = [...(answers.projects ?? []), entry];
  await askSteps(input, answers, entry, true);
}

async function editProject(
  input: ProjectsInput,
  answers: WizardAnswers,
  project: Project,
): Promise<void> {
  const others = projectsOf(answers).filter((p) => p.name !== project.name);
  const root = await askRoot(input, [], project.root);
  const name = await askName(
    input,
    others.map((p) => p.name),
    project.name,
  );
  const summary = await input.prompter.text('Summary (- for none)', project.summary ?? NO_SUMMARY);
  const entry: Project = { ...project, name, root };
  delete entry.summary;
  if (summary !== NO_SUMMARY && summary !== '') entry.summary = summary;
  delete entry.featuresDir;
  const previousDir = projectPaths(project).featuresDir;
  const featuresDir = await askMap(input, answers, entry, previousDir);
  if (featuresDir !== undefined) entry.featuresDir = featuresDir;
  const renamed = name !== project.name;
  if (renamed) {
    warnSpecs(input, answers, project.name);
    await retagSteps(input.prompter, answers, project.name, name);
  }
  answers.projects = (answers.projects ?? []).map((e) => (same(e, project) ? entry : e));
  await askSteps(input, answers, entry, false);
}

function same(entry: unknown, project: Project): boolean {
  const parsed = ProjectSchema.safeParse(entry);
  return parsed.success && parsed.data.name === project.name;
}

async function removeProject(
  input: ProjectsInput,
  answers: WizardAnswers,
  project: Project,
): Promise<void> {
  warnSpecs(input, answers, project.name);
  await retagSteps(input.prompter, answers, project.name, null);
  dropPlanned(answers, projectPaths(project).featuresDir);
  answers.projects = (answers.projects ?? []).filter((e) => !same(e, project));
}

function listLines(input: ProjectsInput, answers: WizardAnswers, projects: Project[]): string[] {
  const nameWidth = Math.max(...projects.map((p) => p.name.length));
  const rootWidth = Math.max(...projects.map((p) => p.root.length));
  return projects.map((p) => {
    const on = mapIsOn(input.repoRoot, answers, projectPaths(p).featuresDir);
    return `${p.name.padEnd(nameWidth)}  ${p.root.padEnd(rootWidth)}  map ${on ? 'on' : 'off'}`;
  });
}

/** The Projects section (MRD-21): list, add, edit and remove projects. */
export async function askProjects(input: ProjectsInput, answers: WizardAnswers): Promise<void> {
  for (;;) {
    const projects = projectsOf(answers);
    const lines = projects.length === 0 ? [] : listLines(input, answers, projects);
    input.write(`Projects — ${projects.length} configured\n`);
    const options = [
      ...projects.map((_, i) => ({ key: String(i + 1), label: lines[i] ?? '' })),
      { key: String(projects.length + 1), label: 'Add a project' },
      { key: String(projects.length + 2), label: 'Back' },
    ];
    const back = String(projects.length + 2);
    const choice = await input.prompter.choose('Choice', options, back);
    if (choice === back) return;
    if (choice === String(projects.length + 1)) {
      await addProject(input, answers);
      continue;
    }
    const project = projects[Number(choice) - 1];
    if (project === undefined) continue;
    const action = await input.prompter.choose(
      'Choice',
      [
        { key: 'e', label: 'Edit' },
        { key: 'r', label: 'Remove' },
        { key: 'b', label: 'Back' },
      ],
      'b',
    );
    if (action === 'e') await editProject(input, answers, project);
    else if (action === 'r') await removeProject(input, answers, project);
  }
}
