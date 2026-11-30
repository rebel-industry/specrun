// Spike: verifies what CT-3 needs from auto-compaction in Agent SDK sessions (CTD-4).
//   P1 the session compacts by itself with settings.autoCompactWindow
//   P2 additionalContext of a SessionStart hook with source "compact" reaches the model
//   P3 a resume of the compacted session keeps the small context and compacts again
//   P4 costs stay cumulative over both queries
// Every message is written to spikes/out/compaction-<run>.jsonl; a summary is printed at the end.
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  query,
  type HookCallback,
  type Options,
  type SDKMessage,
} from '@anthropic-ai/claude-agent-sdk';

const AUTO_COMPACT_WINDOW = 100_000;
const FILES_PER_RUN = 8;
const LINES_PER_FILE = 380;

const OUT = join(import.meta.dirname, 'out');
mkdirSync(OUT, { recursive: true });

const workdir = mkdtempSync(join(tmpdir(), 'specrun-compaction-'));
execFileSync('git', ['init', '-q'], { cwd: workdir });

// Random so the word cannot come from anywhere but the hook.
const CODE_WORD = `HERON-${randomBytes(4).toString('hex').toUpperCase()}`;

const WORDS = [
  'harbor',
  'lantern',
  'meadow',
  'granite',
  'orchard',
  'quarry',
  'saddle',
  'thicket',
  'vessel',
  'willow',
  'bramble',
  'cinder',
  'drizzle',
  'ember',
  'furrow',
  'glacier',
  'hollow',
  'juniper',
  'kettle',
  'ledger',
  'marrow',
  'nectar',
  'oxbow',
  'pewter',
  'quill',
  'russet',
  'spindle',
  'tundra',
  'umber',
  'velvet',
  'wharf',
  'yarrow',
  'zephyr',
  'almanac',
  'bellows',
  'cobble',
];

/** Filler text with distinct lines, so the files cost real tokens and don't cache as one blob. */
function fillerFile(fileIndex: number): string {
  const lines: string[] = [];
  let seed = fileIndex * 7919 + 17;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed;
  };
  for (let line = 1; line <= LINES_PER_FILE; line++) {
    const words = Array.from({ length: 22 }, () => WORDS[next() % WORDS.length]);
    lines.push(`${fileIndex}.${line} ${words.join(' ')} ${next() % 100000}.`);
  }
  return lines.join('\n') + '\n';
}

function writeFiles(prefix: string, from: number): string[] {
  const names: string[] = [];
  for (let i = from; i < from + FILES_PER_RUN; i++) {
    const name = `${prefix}-${String(i).padStart(2, '0')}.txt`;
    writeFileSync(join(workdir, name), fillerFile(i));
    names.push(name);
  }
  return names;
}

type HookCall = { run: string; source: string; at: string };
const hookCalls: HookCall[] = [];
const current = { run: '' };

const sessionStart: HookCallback = async (input) => {
  if (input.hook_event_name !== 'SessionStart') return {};
  hookCalls.push({ run: current.run, source: input.source, at: new Date().toISOString() });
  if (input.source !== 'compact') return {};
  return {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: `The code word for this session is ${CODE_WORD}. Report it when asked.`,
    },
  };
};

const baseOptions: Options = {
  cwd: workdir,
  model: 'haiku',
  maxTurns: 40,
  tools: ['Read', 'Bash'],
  allowedTools: ['Read', 'Bash'],
  permissionMode: 'dontAsk',
  settingSources: [],
  settings: { autoCompactWindow: AUTO_COMPACT_WINDOW },
  hooks: { SessionStart: [{ hooks: [sessionStart] }] },
};

type Turn = { context: number; input: number; cacheRead: number; cacheWrite: number };
type Summary = {
  run: string;
  sessionId?: string;
  turns: Turn[];
  compactBoundaries: unknown[];
  answer?: string;
  result?: Record<string, unknown>;
  messageTypes: Record<string, number>;
};

async function run(name: string, prompt: string, options: Options): Promise<Summary> {
  current.run = name;
  const file = join(OUT, `compaction-${name}.jsonl`);
  writeFileSync(file, '');
  const summary: Summary = { run: name, turns: [], compactBoundaries: [], messageTypes: {} };
  // One API response can arrive as several assistant messages with the same usage.
  const seen = new Set<string>();
  for await (const message of query({ prompt, options }) as AsyncIterable<SDKMessage>) {
    appendFileSync(file, JSON.stringify(message) + '\n');
    const key = 'subtype' in message ? `${message.type}:${String(message.subtype)}` : message.type;
    summary.messageTypes[key] = (summary.messageTypes[key] ?? 0) + 1;
    if (message.type === 'system' && message.subtype === 'init') {
      summary.sessionId = message.session_id;
    } else if (message.type === 'system' && message.subtype === 'compact_boundary') {
      summary.compactBoundaries.push({ ...message.compact_metadata, atTurn: summary.turns.length });
    } else if (message.type === 'assistant') {
      if (seen.has(message.message.id)) continue;
      seen.add(message.message.id);
      const u = message.message.usage;
      const cacheRead = u.cache_read_input_tokens ?? 0;
      const cacheWrite = u.cache_creation_input_tokens ?? 0;
      summary.turns.push({
        context: u.input_tokens + cacheRead + cacheWrite,
        input: u.input_tokens,
        cacheRead,
        cacheWrite,
      });
    } else if (message.type === 'result') {
      if (message.subtype === 'success') summary.answer = message.result;
      summary.result = {
        subtype: message.subtype,
        num_turns: message.num_turns,
        total_cost_usd: message.total_cost_usd,
        modelUsage: message.modelUsage,
        session_id: message.session_id,
      };
    }
  }
  return summary;
}

function readingPrompt(files: string[]): string {
  return [
    'You are testing context handling. Do exactly this:',
    `1. Read these files with the Read tool, one per turn, in this order: ${files.join(', ')}.`,
    '   Never read two files in the same turn and never use Bash to read them. Read each file',
    '   completely. Do not summarize them; after each read just continue with the next file.',
    '2. When all files are read, answer with one line: "CODE WORD: <word>" with the code word',
    '   for this session if your context names one, or "CODE WORD: NONE" if it does not.',
  ].join('\n');
}

console.log(`workdir: ${workdir}`);
console.log(`code word: ${CODE_WORD}`);

const first = await run('run1', readingPrompt(writeFiles('part-a', 1)), baseOptions);

const second = first.sessionId
  ? await run('run2-resume', readingPrompt(writeFiles('part-b', FILES_PER_RUN + 1)), {
      ...baseOptions,
      resume: first.sessionId,
    })
  : undefined;

const report = {
  codeWord: CODE_WORD,
  autoCompactWindow: AUTO_COMPACT_WINDOW,
  first,
  second,
  hookCalls,
};
writeFileSync(join(OUT, 'compaction-summary.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
