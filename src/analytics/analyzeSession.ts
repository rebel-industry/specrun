import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { SYNTHETIC_MODEL } from '../session/agentSession.js';
import { bashFileAccess } from './bashFiles.js';
import type { SessionMetrics } from './metricsSchema.js';
import { COMMON_FILES } from './readFirst.js';

export const DEFAULT_TEST_PATTERNS: readonly string[] = [
  'vitest',
  'npm test',
  'npm run test',
  'spec-verify',
  'tsc',
  'typecheck',
  'lint',
  ':test',
  'nx test',
];

/** The default patterns plus the project's own verify commands, which agents often run as is. */
export function testPatternsFor(verifyCommands: readonly string[]): string[] {
  return [...new Set([...DEFAULT_TEST_PATTERNS, ...verifyCommands])];
}

export interface AnalyzeOptions {
  /** Paths from the brief; `null` when the brief could not be read. */
  readFirst: readonly string[] | null;
  testPatterns?: readonly string[];
  /** First turn (1-based) counted as fix; default none. */
  fixFromTurn?: number;
}

const MAX_FILES = 30;
const MAX_BASH = 10;
const COMMAND_CHARS = 120;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null;
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

type ToolUse = { id: string; name: string; input: unknown };
type Turn = { usage: Rec; tools: ToolUse[] };
type Counter = { calls: number; resultChars: number };
type FileAccess = { reads: string[]; edits: string[]; changesFiles: boolean };
const NO_ACCESS: FileAccess = { reads: [], edits: [], changesFiles: false };

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => (isRec(block) && typeof block.text === 'string' ? block.text : ''))
    .join('');
}

// zsh: `cd:1: no such file or directory: <dir>`, bash: `cd: <dir>: No such file or directory`.
const FAILED_CD = [
  /\bcd:\d*: no such file or directory: (.+)$/gim,
  /\bcd: (.+): No such file or directory$/gim,
];

/** Directories a command's `cd` could not enter: the shell stayed where it was. */
function failedCds(output: string): string[] {
  return FAILED_CD.flatMap((pattern) => [...output.matchAll(pattern)].map((m) => m[1] ?? ''));
}

function relativize(path: string, cwd: string | null): string {
  if (cwd === null) return path;
  const base = cwd.endsWith('/') ? cwd : `${cwd}/`;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

function isInside(path: string, cwd: string): boolean {
  return path === cwd || path.startsWith(cwd.endsWith('/') ? cwd : `${cwd}/`);
}

/** The Bash tool's working directory, which carries over between calls like Claude Code's. */
type Shell = { dir: string | null };

/**
 * Agents read and edit through Bash (`sed -n`, `cat`, Python scripts) as much as through
 * Read / Edit, so both count. Bash paths outside the worktree are scratch files and logs.
 */
function fileAccess(
  tool: { name: string; input: unknown },
  cwd: string | null,
  shell: Shell,
  output: string,
): FileAccess {
  const input = isRec(tool.input) ? tool.input : {};
  if (tool.name === 'Bash') {
    if (typeof input.command !== 'string') return NO_ACCESS;
    const access = bashFileAccess(input.command, {
      dir: shell.dir,
      root: cwd,
      failedCds: failedCds(output),
    });
    // Claude Code moves a shell that left the working directory back into it.
    shell.dir =
      cwd !== null && access.dir !== null && !isInside(access.dir, cwd) ? cwd : access.dir;
    const inside = (path: string): boolean => cwd === null || isInside(path, cwd);
    const local = (paths: string[]): string[] =>
      paths.filter(inside).map((p) => relativize(p, cwd));
    const edits = local(access.edits);
    const outsideOnly = access.edits.length > 0 && edits.length === 0;
    return {
      reads: local(access.reads),
      edits,
      changesFiles: access.changesFiles && !outsideOnly,
    };
  }
  const path = typeof input.file_path === 'string' ? relativize(input.file_path, cwd) : null;
  if (EDIT_TOOLS.has(tool.name))
    return { reads: [], edits: path === null ? [] : [path], changesFiles: true };
  if (tool.name === 'Read' && path !== null)
    return { reads: [path], edits: [], changesFiles: false };
  return NO_ACCESS;
}

function isTestTurn(tools: readonly ToolUse[], patterns: readonly string[]): boolean {
  if (tools.length === 0) return false;
  return tools.every((tool) => {
    if (tool.name !== 'Bash' || !isRec(tool.input)) return false;
    const command = tool.input.command;
    return typeof command === 'string' && patterns.some((p) => command.includes(p));
  });
}

function bashCommand(tool: { name: string; input: unknown }): string | null {
  if (tool.name !== 'Bash' || !isRec(tool.input)) return null;
  const command = tool.input.command;
  return typeof command === 'string' ? command.slice(0, COMMAND_CHARS) : null;
}

/** Pure: the cost picture of one session segment from its SDK messages. */
export function analyzeSession(
  messages: readonly SDKMessage[],
  options: AnalyzeOptions,
): SessionMetrics {
  const patterns = options.testPatterns ?? DEFAULT_TEST_PATTERNS;
  const fixFrom = options.fixFromTurn ?? Number.POSITIVE_INFINITY;
  let cwd: string | null = null;
  // One turn per API message id: streamed blocks share it; the last usage is the final one.
  const turns = new Map<string, Turn>();
  const toolById = new Map<string, { name: string; input: unknown }>();
  const results: { id: string; chars: number }[] = [];
  const outputs = new Map<string, string>();

  for (const message of messages as readonly unknown[]) {
    if (!isRec(message)) continue;
    if (
      message.type === 'system' &&
      message.subtype === 'init' &&
      typeof message.cwd === 'string'
    ) {
      cwd ??= message.cwd;
      continue;
    }
    // Subagent traffic has its own context; it is not part of the main curve.
    if (message.parent_tool_use_id != null) continue;
    const body = message.message;
    if (!isRec(body)) continue;
    if (message.type === 'assistant' && body.model === SYNTHETIC_MODEL) continue;
    if (message.type === 'assistant' && typeof body.id === 'string') {
      const turn = turns.get(body.id) ?? { usage: {}, tools: [] };
      if (isRec(body.usage)) turn.usage = body.usage;
      if (Array.isArray(body.content)) {
        for (const block of body.content) {
          if (!isRec(block) || block.type !== 'tool_use' || typeof block.name !== 'string')
            continue;
          const id = typeof block.id === 'string' ? block.id : '';
          turn.tools.push({ id, name: block.name, input: block.input });
          toolById.set(id, { name: block.name, input: block.input });
        }
      }
      turns.set(body.id, turn);
    } else if (message.type === 'user' && Array.isArray(body.content)) {
      for (const block of body.content) {
        if (isRec(block) && block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          const text = resultText(block.content);
          results.push({ id: block.tool_use_id, chars: text.length });
          outputs.set(block.tool_use_id, text);
        }
      }
    }
  }

  const toolStats = new Map<string, Counter>();
  const fileStats = new Map<string, { reads: number; edits: number; resultChars: number }>();
  const bashStats = new Map<string, { calls: number; outputChars: number }>();
  const readPaths = new Set<string>();
  // Bash reads are mostly line ranges: reading another range is no re-read.
  const readToolPaths = new Set<string>();
  const accessById = new Map<string, FileAccess>();
  let rereads = 0;
  const shell: Shell = { dir: cwd ?? '' };

  const fileEntry = (path: string): { reads: number; edits: number; resultChars: number } => {
    const entry = fileStats.get(path) ?? { reads: 0, edits: 0, resultChars: 0 };
    fileStats.set(path, entry);
    return entry;
  };

  for (const turn of turns.values()) {
    for (const tool of turn.tools) {
      const stat = toolStats.get(tool.name) ?? { calls: 0, resultChars: 0 };
      stat.calls += 1;
      toolStats.set(tool.name, stat);
      const access = fileAccess(tool, cwd, shell, outputs.get(tool.id) ?? '');
      accessById.set(tool.id, access);
      for (const path of access.reads) {
        fileEntry(path).reads += 1;
        readPaths.add(path);
      }
      for (const path of access.edits) fileEntry(path).edits += 1;
      if (tool.name === 'Read') {
        for (const path of access.reads) {
          if (readToolPaths.has(path)) rereads += 1;
          readToolPaths.add(path);
        }
      }
      const command = bashCommand(tool);
      if (command !== null) {
        const entry = bashStats.get(command) ?? { calls: 0, outputChars: 0 };
        entry.calls += 1;
        bashStats.set(command, entry);
      }
    }
  }
  for (const result of results) {
    const tool = toolById.get(result.id);
    if (tool === undefined) continue;
    const stat = toolStats.get(tool.name);
    if (stat !== undefined) stat.resultChars += result.chars;
    // Output of a command printing several files cannot be split between them.
    const reads = accessById.get(result.id)?.reads ?? [];
    const [only] = reads;
    if (reads.length === 1 && only !== undefined) fileEntry(only).resultChars += result.chars;
    const command = bashCommand(tool);
    const entry = command === null ? undefined : bashStats.get(command);
    if (entry !== undefined) entry.outputChars += result.chars;
  }

  const turnList = [...turns.values()].map((turn, i) => {
    const cacheRead = num(turn.usage.cache_read_input_tokens);
    const cacheWrite = num(turn.usage.cache_creation_input_tokens);
    return {
      n: i + 1,
      context: num(turn.usage.input_tokens) + cacheRead + cacheWrite,
      cacheRead,
      cacheWrite,
      output: num(turn.usage.output_tokens),
      tools: turn.tools.map((t) => t.name),
      raw: turn,
    };
  });

  const firstEdit = turnList.findIndex((t) =>
    t.raw.tools.some((x) => accessById.get(x.id)?.changesFiles === true),
  );
  // Without any edit the whole segment was orientation.
  const firstEditN = firstEdit === -1 ? Number.POSITIVE_INFINITY : firstEdit + 1;
  const phases: SessionMetrics['phases'] = {
    orient: { turns: 0, tokens: 0 },
    implement: { turns: 0, tokens: 0 },
    test: { turns: 0, tokens: 0 },
    fix: { turns: 0, tokens: 0 },
  };
  for (const turn of turnList) {
    const phase =
      turn.n >= fixFrom
        ? 'fix'
        : turn.n < firstEditN
          ? 'orient'
          : isTestTurn(turn.raw.tools, patterns)
            ? 'test'
            : 'implement';
    phases[phase].turns += 1;
    phases[phase].tokens += turn.context + turn.output;
  }

  let brief: SessionMetrics['brief'] = null;
  const readFirst = options.readFirst;
  if (readFirst !== null) {
    const covers = (entry: string, path: string): boolean =>
      path === entry || path.startsWith(entry.endsWith('/') ? entry : `${entry}/`);
    const read = [...readPaths];
    brief = {
      readFirst: [...readFirst],
      read: readFirst.filter((entry) => read.some((p) => covers(entry, p))),
      unread: readFirst.filter((entry) => !read.some((p) => covers(entry, p))),
      extraReads: read.filter(
        (p) => !COMMON_FILES.includes(p) && !readFirst.some((entry) => covers(entry, p)),
      ),
    };
  }

  return {
    turns: turnList.map(({ raw: _raw, ...turn }) => turn),
    peakContext: Math.max(0, ...turnList.map((t) => t.context)),
    tools: [...toolStats]
      .map(([name, s]) => ({ name, ...s }))
      .sort((a, b) => b.resultChars - a.resultChars),
    files: [...fileStats]
      .map(([path, s]) => ({ path, ...s }))
      .sort((a, b) => b.resultChars - a.resultChars)
      .slice(0, MAX_FILES),
    rereads,
    bash: [...bashStats]
      .map(([command, s]) => ({ command, ...s }))
      .sort((a, b) => b.outputChars - a.outputChars)
      .slice(0, MAX_BASH),
    brief,
    phases,
    estimate: true,
  };
}
