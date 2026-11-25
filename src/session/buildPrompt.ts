import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config/configSchema.js';
import { resolveProjects } from '../config/projects.js';
import type { CompleteTaskPayload, Deviation } from '../events/eventSchema.js';
import { formatQuestion } from '../events/formatQuestion.js';
import type { SpecState } from '../events/taskState.js';
import type { LoadedSpec } from '../spec/loadSpec.js';
import { taskProjects } from '../spec/specProjects.js';
import type { SpecTask } from '../spec/specSchema.js';

/** Next to the compiled module in `dist/session/` (copied by the build) and in `src/session/`. */
export const PROTOCOL_PATH = fileURLToPath(new URL('./protocol.md', import.meta.url));

export const PART_SEPARATOR = '\n\n---\n\n';
const NO_NOTES = 'No notes recorded.';

export function loadProtocol(path: string = PROTOCOL_PATH): string {
  return readFileSync(path, 'utf8');
}

export interface PromptParts {
  protocol: number;
  spec: number;
  brief: number;
  deps: number;
}

export interface BuiltPrompt {
  text: string;
  /** Characters per part, recorded on `session.started`. */
  parts: PromptParts;
}

export interface BuildPromptInput {
  spec: LoadedSpec;
  task: SpecTask;
  state: SpecState;
  protocol: string;
  /** Project mode: the config and the checkout (worktree) the paths are looked up in. */
  workspace?: { config: Pick<Config, 'projects'>; repoRoot: string };
}

function formatDeviation({ kind, decision, what, why, question }: Deviation): string {
  const head = decision === undefined ? '' : `${decision}: `;
  const line = `- [${kind}] ${head}${what} — ${why}`;
  return question === undefined ? line : `${line}\n  - ${formatQuestion(question)}`;
}

function dependencySection(id: string, completed: CompleteTaskPayload | null): string {
  const lines = [`## Implementation notes of ${id} (dependency)`, ''];
  const notes = completed?.notes ?? [];
  const deviations = completed?.deviations ?? [];
  if (notes.length === 0 && deviations.length === 0) lines.push(NO_NOTES);
  lines.push(...notes.map((note) => `- ${note}`));
  if (deviations.length > 0) {
    if (notes.length > 0) lines.push('');
    lines.push('Deviations:', '', ...deviations.map(formatDeviation));
  }
  return lines.join('\n');
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

/** MRD-11: where the task's projects keep their indexes and maps; '' in single-map mode. */
function projectsSection({
  spec,
  task,
  workspace,
}: Pick<BuildPromptInput, 'spec' | 'task' | 'workspace'>): string {
  if (workspace === undefined) return '';
  const all = resolveProjects(workspace.config);
  if (all.length === 0) return '';
  const names = taskProjects(spec.spec, task, workspace.config);
  const chosen = names === null ? all : all.filter((project) => names.includes(project.name));
  const lines = chosen.map((project) => {
    const index = existsSync(join(workspace.repoRoot, project.indexFile))
      ? project.indexFile
      : 'no index';
    const map = isDirectory(join(workspace.repoRoot, project.featuresDir))
      ? project.featuresDir
      : 'no feature map';
    return `- \`${project.name}\` (${project.root}) — index ${index} · feature map ${map}`;
  });
  return ['## Projects of this task', '', ...lines].join('\n');
}

/** Protocol + spec prompt (`{TASK}` replaced) + brief + one notes section per need, in order. */
export function buildPrompt(input: BuildPromptInput): BuiltPrompt {
  const { spec, task, state, protocol } = input;
  const taskPrompt =
    spec.taskPromptPath === null
      ? ''
      : readFileSync(spec.taskPromptPath, 'utf8').replaceAll('{TASK}', task.id).trim();
  const specPrompt = [taskPrompt, projectsSection(input)]
    .filter((part) => part.length > 0)
    .join('\n\n');
  const brief = readFileSync(spec.briefPath(task.id), 'utf8').trim();
  const deps = task.needs
    .map((id) => dependencySection(id, state.tasks.get(id)?.lastCompleted ?? null))
    .join('\n\n');
  const protocolText = protocol.trim();
  const sections = [protocolText, specPrompt, brief, deps];
  return {
    text: sections.filter((section) => section.length > 0).join(PART_SEPARATOR) + '\n',
    parts: {
      protocol: protocolText.length,
      spec: specPrompt.length,
      brief: brief.length,
      deps: deps.length,
    },
  };
}
