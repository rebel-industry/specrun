import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { runShell, type ProcessRunner } from '../process/run.js';
import type { Lock } from '../runner/lock.js';

export type VerifyStep = Config['verify'][number];

/** Projects a check is scoped to; null is every project (single-map mode, a spec without any). */
export type ProjectScope = readonly string[] | null;

/**
 * MRD-7: which steps run. `task` scopes `verify`; `final` scopes `verifyFinal`, which is appended
 * when the tree is about to be the spec's result (its last task, a merge) — the fast per-task
 * steps may cover only what the change touches. `'skip'` leaves `verifyFinal` out.
 */
export interface VerifyScope {
  task: ProjectScope;
  final: ProjectScope | 'skip';
}

export function verifySteps(
  config: Pick<Config, 'verify' | 'verifyFinal'>,
  scope: VerifyScope,
): VerifyStep[] {
  const steps = stepsFor(config.verify, scope.task);
  return scope.final === 'skip' ? steps : [...steps, ...stepsFor(config.verifyFinal, scope.final)];
}

/** Every step of a spec's result (`verify` and `verifyFinal`) for the spec's projects. */
export function finalVerifySteps(
  config: Pick<Config, 'verify' | 'verifyFinal'>,
  projects: ProjectScope,
): VerifyStep[] {
  return verifySteps(config, { task: projects, final: projects });
}

/** A step without projects always runs; one with projects only where they meet the scope. */
function stepsFor(steps: readonly VerifyStep[], projects: ProjectScope): VerifyStep[] {
  if (projects === null) return [...steps];
  const wanted = new Set(projects);
  return steps.filter(
    (step) => step.projects === undefined || step.projects.some((name) => wanted.has(name)),
  );
}

export interface VerifyStepResult {
  name: string;
  ok: boolean;
  durationMs: number;
  /** Set when the step ran twice (CTD-9), green or red. */
  rerun?: true;
}

export interface VerifyResult {
  ok: boolean;
  durationMs: number;
  steps: VerifyStepResult[];
  /** Empty when ok. */
  summary: string;
}

export interface RunVerifyInput {
  steps: readonly VerifyStep[];
  cwd: string;
  logFile: string;
  run: ProcessRunner;
  /** After each step; `next` is the step that runs now, null when this was the last one. */
  onStep?: (finished: VerifyStepResult, next: string | null) => void;
  /**
   * CTD-10: taken before the first step (waiting is not part of `durationMs`) and released after
   * the last one, reruns included, also on an error. Without it nothing is locked.
   */
  lock?: () => Promise<Lock>;
}

const MAX_SUMMARY_LINES = 80;
const TAIL_LINES = 40;
const ERROR_LINE =
  /error TS\d+|^\s*(FAIL|×) |AssertionError|TestingLibraryElementError|Unable to find|^\s*(Error|TypeError|ReferenceError|SyntaxError):|^\s*[-+] (Expected|Received)|^\s*(Expected|Received)\b|❯ .*:\d+:\d+/;
// ESLint's stylish format: an absolute file path line, then indented `line:col  error  …` lines.
// Warnings are left out — they don't fail the step.
const ESLINT_FILE = /^\/\S/;
const ESLINT_ERROR = /^\s+\d+:\d+\s+error\s/;

// eslint-disable-next-line no-control-regex -- stripping terminal colour codes
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

function errorLines(lines: readonly string[]): string[] {
  const picked: string[] = [];
  let file: string | null = null;
  let shownFile: string | null = null;
  for (const line of lines) {
    if (ESLINT_FILE.test(line)) {
      file = line;
    } else if (ESLINT_ERROR.test(line)) {
      if (file !== null && file !== shownFile) picked.push(file);
      shownFile = file;
      picked.push(line);
    } else if (ERROR_LINE.test(line) && !line.includes('node_modules/')) {
      picked.push(line);
    }
  }
  return [...new Set(picked)];
}

/** Header + the lines worth showing (or the output tail), at most 79 lines; the caller adds the log path. */
export function summarizeFailure(stepName: string, output: string): string {
  const all = output.replace(ANSI, '').split('\n');
  const matched = errorLines(all);
  const body =
    matched.length > 0 ? matched : all.filter((line) => line.trim() !== '').slice(-TAIL_LINES);
  return [`Step "${stepName}" failed:`, ...body.slice(0, MAX_SUMMARY_LINES - 2)].join('\n');
}

function logSection(title: string, output: string): string {
  return `===== ${title} =====\n${output}${output.endsWith('\n') ? '' : '\n'}`;
}

export async function runVerify(input: RunVerifyInput): Promise<VerifyResult> {
  const lock = input.lock === undefined ? null : await input.lock();
  try {
    return await runSteps(input);
  } finally {
    lock?.release();
  }
}

async function runSteps(input: RunVerifyInput): Promise<VerifyResult> {
  const { steps, cwd, logFile, run } = input;
  await mkdir(dirname(logFile), { recursive: true });
  await writeFile(logFile, '');

  const results: VerifyStepResult[] = [];
  let summary = '';
  let total = 0;
  for (const [index, step] of steps.entries()) {
    let result = await runShell(step.command, { cwd }, run);
    let output = result.stdout + result.stderr;
    await appendFile(logFile, logSection(step.name, output));
    let durationMs = result.durationMs;
    const rerun = result.code !== 0;
    if (rerun) {
      // CTD-8: a red step runs once more on the same tree, so a flaky one costs no fix round.
      result = await runShell(step.command, { cwd }, run);
      output = result.stdout + result.stderr;
      await appendFile(logFile, logSection(`${step.name} (rerun)`, output));
      durationMs += result.durationMs;
    }
    total += durationMs;
    const ok = result.code === 0;
    const finished: VerifyStepResult = {
      name: step.name,
      ok,
      durationMs,
      ...(rerun ? { rerun: true as const } : {}),
    };
    results.push(finished);
    input.onStep?.(finished, ok ? (steps[index + 1]?.name ?? null) : null);
    if (!ok) {
      summary = `${summarizeFailure(step.name, output)}\nFull log: ${logFile}`;
      break;
    }
  }
  return { ok: results.every((r) => r.ok), durationMs: total, steps: results, summary };
}
