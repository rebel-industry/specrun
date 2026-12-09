import type { Command } from 'commander';
import {
  isShelved,
  readArchivedHistories,
  refuseShelved,
  type ShelvedHistory,
} from '../../archive/history.js';
import {
  isSettled,
  nextCommand,
  remainingWork,
  reviewParts,
  type RemainingWork,
} from '../../archive/remainingWork.js';
import { findRepoRoot, loadConfig } from '../../config/loadConfig.js';
import { readEvents } from '../../events/eventStore.js';
import {
  deriveState,
  nextAction,
  type NextAction,
  type SpecState,
} from '../../events/taskState.js';
import { isProcessAlive, lockFile, readLockPid } from '../../runner/lock.js';
import { formatUsd } from '../../progress/renderProgress.js';
import { SpecrunError } from '../../errors.js';
import { mergedSpecs, specsUntilOffer } from '../../improve/mergedSpecs.js';
import { SHARED_BRANCH } from '../../workspace/specWorkspace.js';
import { listSpecs, loadSpec } from '../../spec/loadSpec.js';
import type { Config } from '../../config/configSchema.js';
import { activeSpecFiles, type ActiveSpecFiles, type CliDeps } from '../cliDeps.js';
import { specsOfProject } from '../specInputs.js';
import { table } from '../table.js';

interface Overview {
  name: string;
  /** Only in project mode (MRD-13). */
  projects?: string[];
  done: number;
  total: number;
  blocked: number;
  /** Where the live copy is: own worktree, the shared one of `run --all`, or the checkout. */
  workspace: ActiveSpecFiles['workspace'];
  runningPid: number | null;
  unreviewed: UnreviewedInfo;
  readyToClose: boolean;
}

interface UnreviewedInfo {
  deviations: number;
  improvements: number;
  proposedAdrs: number;
}

/** SRD-35: in the same list, so `--json` keeps its shape; only its branch has the spec. */
interface ShelvedOverview {
  name: string;
  projects?: string[];
  /** Tasks done when it was shelved; the total is only on the branch. */
  done: number;
  workspace: 'shelved';
  shelved: ShelvedHistory['outcome'];
}

function shelvedOverviews(
  repoRoot: string,
  config: Config,
  only: readonly string[] | null,
): ShelvedOverview[] {
  return readArchivedHistories(repoRoot, config)
    .filter(isShelved)
    .filter((history) => only === null || only.includes(history.spec))
    .map((history) => ({
      name: history.spec,
      ...(config.projects.length > 0 ? { projects: history.projects } : {}),
      done: history.samples.length,
      workspace: 'shelved',
      shelved: history.outcome,
    }));
}

function runningPid(repoRoot: string, spec: string): number | null {
  const pid = readLockPid(lockFile(repoRoot, spec));
  return pid !== null && isProcessAlive(pid) ? pid : null;
}

function load(repoRoot: string, config: Config, name: string) {
  const files = activeSpecFiles(repoRoot, config, name);
  const { spec } = loadSpec(files.base, config, name);
  const state: SpecState = deriveState(spec, readEvents(files.eventsFile).events);
  return { files, spec, state };
}

function unreviewedInfo(work: RemainingWork): UnreviewedInfo {
  return {
    deviations: work.deviations,
    improvements: work.improvements,
    proposedAdrs: work.proposedAdrs.length,
  };
}

/** The step before the close of a spec with every task done; empty while tasks are left. */
function closingCell(work: RemainingWork, pid: number | null): string {
  if (pid !== null || work.unfinished.length > 0) return '';
  return isSettled(work) ? 'ready to close' : `review: ${reviewParts([work]).join(', ')}`;
}

function overview(
  repoRoot: string,
  config: Config,
  name: string,
): { info: Overview; closing: string } {
  const { files, spec, state } = load(repoRoot, config, name);
  const work = remainingWork(files.base, config, name);
  const pid = runningPid(repoRoot, name);
  const statuses = [...state.tasks.values()].map((task) => task.status);
  const info: Overview = {
    name,
    ...(config.projects.length > 0 ? { projects: spec.projects ?? [] } : {}),
    done: statuses.filter((s) => s === 'done').length,
    total: spec.tasks.length,
    blocked: statuses.filter((s) => s === 'blocked').length,
    workspace: files.workspace,
    runningPid: pid,
    unreviewed: unreviewedInfo(work),
    readyToClose: pid === null && isSettled(work),
  };
  return { info, closing: closingCell(work, pid) };
}

/** The Projects column exists in project mode only; `—` marks an untagged spec (MRD-5). */
function projectCell(s: { projects?: string[] }): string[] {
  if (s.projects === undefined) return [];
  return [s.projects.length === 0 ? '—' : s.projects.join(', ')];
}

const NEXT_LABELS: Record<NextAction, string> = {
  start: '',
  resume: 'resume',
  're-verify': 're-verify',
  'wait-retry': '--retry-blocked',
  retry: '',
};

export function register(program: Command, deps: CliDeps): void {
  program
    .command('status')
    .description('Show the state of all specs, or the task table of one')
    .argument('[spec]', 'spec folder name')
    .option('--project <name>', 'only specs tagged with this project')
    .option('--json', 'machine-readable output')
    .action((name: string | undefined, flags: { json?: boolean; project?: string }) => {
      const repoRoot = findRepoRoot(deps.cwd);
      const config = loadConfig(repoRoot);
      const only =
        flags.project === undefined ? null : specsOfProject(repoRoot, config, flags.project);

      if (name === undefined) {
        const all = listSpecs(repoRoot, config)
          .filter((spec) => only === null || only.includes(spec))
          .map((spec) => overview(repoRoot, config, spec));
        const shelved = shelvedOverviews(repoRoot, config, only);
        // IMD-8: the countdown belongs to the whole repository, not to one project.
        const offerLine = (): string => {
          if (flags.project !== undefined || config.improveEvery === null) return '';
          const count = mergedSpecs(readArchivedHistories(repoRoot, config)).length;
          if (count === 0) return '';
          const k = specsUntilOffer(count, config.improveEvery);
          return `\nNext improve offer: after ${k} more ${k === 1 ? 'spec' : 'specs'}\n`;
        };
        if (flags.json === true) {
          deps.stdout(`${JSON.stringify([...all.map(({ info }) => info), ...shelved], null, 2)}\n`);
          return;
        }
        if (all.length === 0 && shelved.length === 0) {
          deps.stdout(`No specs found under ${config.specsDir}/\n${offerLine()}`);
          return;
        }
        const sections: string[] = [];
        if (all.length > 0) {
          const rows = all.map(({ info: s, closing }) => [
            s.name,
            ...projectCell(s),
            `${s.done}/${s.total}`,
            s.blocked > 0 ? `${s.blocked} blocked` : '',
            s.workspace === 'checkout' ? '' : s.workspace === 'shared' ? 'run --all' : 'worktree',
            s.runningPid === null ? closing : `running (pid ${s.runningPid})`,
          ]);
          sections.push(table(rows));
        }
        if (shelved.length > 0) {
          const rows = shelved.map((s) => [
            s.name,
            ...projectCell(s),
            `${s.done} done`,
            s.shelved.branch,
            s.shelved.remote ?? 'local only',
            s.shelved.shelvedAt.slice(0, 10),
            s.shelved.reason,
          ]);
          sections.push(`Shelved, not merged (specrun unshelve <spec>):\n${table(rows)}`);
        }
        deps.stdout(`${sections.join('\n\n')}\n${offerLine()}`);
        return;
      }

      if (
        !listSpecs(repoRoot, config).includes(name) &&
        activeSpecFiles(repoRoot, config, name).worktree === null
      ) {
        refuseShelved(repoRoot, config, name);
        throw new SpecrunError('spec-missing', `Spec "${name}" not found`);
      }
      const { files, spec, state } = load(repoRoot, config, name);
      const work = remainingWork(files.base, config, name);
      const pid = runningPid(repoRoot, name);
      const branch =
        files.workspace === 'shared' ? SHARED_BRANCH : (spec.branch ?? `specrun/${name}`);
      const tasks = spec.tasks.map((task) => {
        const s = state.tasks.get(task.id);
        const next = s === undefined ? null : nextAction(s, { retryBlocked: false });
        return {
          id: task.id,
          title: task.title,
          size: task.size,
          model: task.model,
          status: s?.status ?? 'todo',
          block: s?.block ?? null,
          parkedRef: s?.parkedRef ?? null,
          next,
          turns: s?.totals.turns ?? 0,
          costUsd: s?.totals.costUsd ?? 0,
        };
      });
      if (flags.json === true) {
        const info = {
          spec: name,
          ...(config.projects.length > 0 ? { projects: spec.projects ?? [] } : {}),
          branch,
          worktree: files.worktree,
          runningPid: pid,
          unreviewed: unreviewedInfo(work),
          readyToClose: pid === null && isSettled(work),
          tasks,
        };
        deps.stdout(`${JSON.stringify(info, null, 2)}\n`);
        return;
      }
      if (config.projects.length > 0 && (spec.projects ?? []).length === 0) {
        deps.stderr(
          `${config.specsDir}/${name}/tasks.yaml: no projects — every project's verify steps run\n`,
        );
      }
      const rows = [
        ['ID', 'TITLE', 'SIZE', 'MODEL', 'STATUS', 'PARKED', 'NEXT', 'TURNS', 'COST'],
        ...tasks.map((t) => [
          t.id,
          t.title,
          t.size,
          t.model,
          t.status !== 'blocked' || t.block === null ? t.status : `${t.status} (${t.block.source})`,
          t.parkedRef === null ? '' : 'parked',
          t.next === null ? '' : NEXT_LABELS[t.next],
          String(t.turns),
          formatUsd(t.costUsd),
        ]),
      ];
      deps.stdout(`${table(rows)}\n\n`);
      deps.stdout(`branch:   ${branch}\n`);
      deps.stdout(`worktree: ${files.worktree ?? '(none)'}\n`);
      deps.stdout(`run:      ${pid === null ? 'not running' : `running (pid ${pid})`}\n`);
      if (pid === null) {
        const close = `specrun close ${files.workspace === 'shared' ? '--all' : name}`;
        deps.stdout(`next:     ${nextCommand(work) ?? close}\n`);
      }
    });
}
