import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DeviationQuestion } from '../events/eventSchema.js';
import { formatQuestion } from '../events/formatQuestion.js';
import { PART_SEPARATOR } from './buildPrompt.js';

/** Next to the compiled module in `dist/session/` (copied by the build) and in `src/session/`. */
export const IMPROVE_PROTOCOL_PATH = fileURLToPath(
  new URL('./improveProtocol.md', import.meta.url),
);

// Two levels up from `src/session/` and `dist/session/` alike: the package ships `plugin/`.
const SKILLS_DIR = new URL('../../plugin/skills/', import.meta.url);
export const EXPLORE_PATH = fileURLToPath(
  new URL('improve-codebase-architecture/EXPLORE.md', SKILLS_DIR),
);
export const CODEBASE_DESIGN_PATH = fileURLToPath(new URL('codebase-design/SKILL.md', SKILLS_DIR));

/** IMD-14: what the improve session knows about one spec of the run. */
export interface ImproveSpecContext {
  name: string;
  title: string;
  readmePath: string;
  /** The spec's done tasks. */
  tasks: { id: string; title: string; commit: string; files: string[] }[];
  /** Every deviation of the spec, reviewed ones too. */
  deviations: {
    /** `deviationId` */
    id: string;
    /** The task that reported the deviation. */
    task: string;
    kind: string;
    what: string;
    why: string;
    question: DeviationQuestion | null;
  }[];
}

export interface ImproveContext {
  specs: ImproveSpecContext[];
}

/** The fixed texts of the prompt: improve protocol, `EXPLORE.md`, the codebase-design vocabulary. */
export interface ImprovePromptParts {
  protocol: string;
  explore: string;
  design: string;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

function stripFrontmatter(markdown: string): string {
  return markdown.replace(FRONTMATTER, '');
}

/** Reads the shipped protocol and skill files; SDK sessions load no plugins (IMD-13). */
export function loadImprovePromptParts(
  paths: { protocol: string; explore: string; design: string } = {
    protocol: IMPROVE_PROTOCOL_PATH,
    explore: EXPLORE_PATH,
    design: CODEBASE_DESIGN_PATH,
  },
): ImprovePromptParts {
  const read = (path: string): string => stripFrontmatter(readFileSync(path, 'utf8'));
  return {
    protocol: read(paths.protocol),
    explore: read(paths.explore),
    design: read(paths.design),
  };
}

function taskLine({ id, title, commit, files }: ImproveSpecContext['tasks'][number]): string {
  const changed = files.length === 0 ? 'no files' : files.map((file) => `\`${file}\``).join(', ');
  return `- ${id} ${title} — commit ${commit} — ${changed}`;
}

function deviationLine({
  id,
  task,
  kind,
  what,
  why,
  question,
}: ImproveSpecContext['deviations'][number]): string {
  const line = `- \`${id}\` ${task} [${kind}] ${what} — ${why}`;
  return question === null ? line : `${line}\n  - ${formatQuestion(question)}`;
}

function specSection(spec: ImproveSpecContext): string {
  const lines = [`## Spec \`${spec.name}\` — ${spec.title}`, '', `README: \`${spec.readmePath}\``];
  lines.push('', '### Done tasks', '');
  lines.push(...(spec.tasks.length === 0 ? ['No done tasks.'] : spec.tasks.map(taskLine)));
  lines.push('', '### Deviations', '');
  lines.push(
    ...(spec.deviations.length === 0
      ? ['No deviations were reported.']
      : spec.deviations.map(deviationLine)),
  );
  return lines.join('\n');
}

function contextSection(context: ImproveContext): string {
  const names = context.specs.map((spec) => `\`${spec.name}\``).join(', ');
  const intro = [
    '# The run',
    '',
    `Specs of this run: ${names}. Start at the code these specs changed — the files of their ` +
      'commits below. That is a hint, not a limit: follow the friction wherever it leads.',
    'The deviations the agents reported are evidence of friction: take them into account and ' +
      'name in each improvement the ids of the deviations it explains.',
    "The decisions in each spec's README and accepted or rejected ADRs are settled: don't " +
      're-litigate them.',
  ].join('\n');
  return [intro, ...context.specs.map(specSection)].join('\n\n');
}

/** Improve protocol + exploration guide + codebase-design vocabulary + the run's context. */
export function buildImprovePrompt(context: ImproveContext, parts: ImprovePromptParts): string {
  const sections = [parts.protocol, parts.explore, parts.design].map((part) => part.trim());
  return [...sections, contextSection(context)].join(PART_SEPARATOR) + '\n';
}

const END_WITH_REPORT =
  'End the session by calling report_improvements with every improvement you found.';

/** IMD-17: the session continues after a plan usage limit reset. */
export function improveLimitResumePrompt(): string {
  return [
    'The session was paused because the plan usage limit was reached; the limit has reset.',
    'Continue exploring where you stopped. ' + END_WITH_REPORT,
  ].join('\n');
}

/** IMD-17: the session continues after a transient error. */
export function improveErrorRetryPrompt(error: string): string {
  const shown = error.length > 200 ? `${error.slice(0, 200)}…` : error;
  return [
    `The session failed with a transient error: "${shown}"`,
    'Continue exploring where you stopped. ' + END_WITH_REPORT,
  ].join('\n');
}

/** IMD-13: sent once, in the same session, when it ended without `report_improvements`. */
export function improveReminderPrompt(): string {
  return [
    'You ended without calling report_improvements — nothing was recorded.',
    'Call report_improvements now with every improvement you found, strongest first, or with ' +
      'an empty list if you found none.',
  ].join('\n');
}
