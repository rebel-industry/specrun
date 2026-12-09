import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  truncateSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { formatIssues } from '../config/loadConfig.js';
import { SpecrunError } from '../errors.js';
import {
  EVENT_TYPES,
  EVENT_VERSION,
  EventSchema,
  type NewEvent,
  type SpecrunEvent,
} from './eventSchema.js';

export const EVENTS_FILE = 'events.jsonl';

export interface ReadResult {
  events: SpecrunEvent[];
  /** Lines with an event type this version doesn't know (written by a newer specrun). */
  unknown: number;
}

export interface ReadOptions {
  onWarning?: (message: string) => void;
}

export interface EventStoreDeps {
  file: string;
  runId: string;
  clock: { now(): Date };
  onWarning?: (message: string) => void;
  /** Seam for tests; defaults to `fsyncSync`. */
  fsync?: (fd: number) => void;
}

export interface EventStore {
  append(event: NewEvent): SpecrunEvent;
  read(): ReadResult;
}

/** Adds version, time and run id; throws on an event the schema rejects. */
export function completeEvent(event: NewEvent, runId: string, at: Date): SpecrunEvent {
  const parsed = EventSchema.safeParse({
    ...event,
    v: EVENT_VERSION,
    at: at.toISOString(),
    runId,
  });
  if (!parsed.success) {
    throw new SpecrunError(
      'events-invalid',
      `Refusing to append an invalid ${event.t} event`,
      formatIssues(parsed.error),
    );
  }
  return parsed.data;
}

export function createEventStore(deps: EventStoreDeps): EventStore {
  const fsync = deps.fsync ?? fsyncSync;
  const readOptions: ReadOptions =
    deps.onWarning === undefined ? {} : { onWarning: deps.onWarning };

  return {
    append(event) {
      const complete = completeEvent(event, deps.runId, deps.clock.now());
      writeEvents(deps.file, [complete], fsync, readOptions.onWarning);
      return complete;
    },
    read() {
      return readEvents(deps.file, readOptions);
    },
  };
}

/**
 * Appends events completed earlier (`completeEvent`), as they are: e.g. a session's events
 * buffered while no log could take them (DSD-10).
 */
export function appendEvents(
  file: string,
  events: readonly SpecrunEvent[],
  options: ReadOptions = {},
): void {
  if (events.length === 0) return;
  writeEvents(file, events, fsyncSync, options.onWarning);
}

function writeEvents(
  file: string,
  events: readonly SpecrunEvent[],
  fsync: (fd: number) => void,
  onWarning: ((message: string) => void) | undefined,
): void {
  mkdirSync(dirname(file), { recursive: true });
  const prefix = repairTornTail(file, onWarning);
  const lines = events.map((event) => `${JSON.stringify(event)}\n`).join('');
  const fd = openSync(file, 'a');
  try {
    appendFileSync(fd, `${prefix}${lines}`);
    fsync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * A crash mid-append leaves bytes after the last newline. Appending behind them would glue two
 * events into one corrupt middle line, so before writing: a complete-but-unterminated line gets
 * its newline (returned as prefix), a torn one — never a recorded event — is cut off.
 */
function repairTornTail(file: string, onWarning: ((message: string) => void) | undefined): string {
  if (!existsSync(file)) return '';
  const size = statSync(file).size;
  if (size === 0 || lastByte(file, size) === 0x0a) return '';
  const content = readFileSync(file);
  const tailStart = content.lastIndexOf(0x0a) + 1;
  const tail = content.subarray(tailStart).toString('utf8');
  if (parsesAsJson(tail)) return '\n';
  truncateSync(file, tailStart);
  onWarning?.(`${file}: removed a half-written last line (${size - tailStart} bytes)`);
  return '';
}

function lastByte(file: string, size: number): number | undefined {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1);
    readSync(fd, buffer, 0, 1, size - 1);
    return buffer[0];
  } finally {
    closeSync(fd);
  }
}

function parsesAsJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Missing file = no events. Only the last line may be unparsable (a crash mid-append). */
export function readEvents(file: string, options: ReadOptions = {}): ReadResult {
  if (!existsSync(file)) return { events: [], unknown: 0 };
  return parseEvents(readFileSync(file, 'utf8'), file, options);
}

/** The log's text, e.g. read from another branch; `file` names it in errors and warnings. */
export function parseEvents(text: string, file: string, options: ReadOptions = {}): ReadResult {
  const lines = text.split('\n');
  const lastIndex = lines.findLastIndex((line) => line.trim() !== '');
  const events: SpecrunEvent[] = [];
  let unknown = 0;

  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const lineNo = index + 1;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (index === lastIndex) {
        options.onWarning?.(`${file}:${lineNo}: skipped a half-written last line (${reason})`);
        continue;
      }
      throw new SpecrunError('events-invalid', `${file} is corrupt`, [`line ${lineNo}: ${reason}`]);
    }
    const type = typeof value === 'object' && value !== null && 't' in value ? value.t : undefined;
    if (typeof type === 'string' && !EVENT_TYPES.has(type)) {
      unknown += 1;
      continue;
    }
    const parsed = EventSchema.safeParse(upgradeLegacy(value));
    if (!parsed.success) {
      throw new SpecrunError(
        'events-invalid',
        `${file} has an invalid event`,
        formatIssues(parsed.error).map((issue) => `line ${lineNo}: ${issue}`),
      );
    }
    events.push(parsed.data);
  }
  return { events, unknown };
}

const SCOPED_EVENT_TYPES: ReadonlySet<unknown> = new Set([
  'session.started',
  'session.identified',
  'session.finished',
  'analytics.session',
]);

/** DSD-7: session events written before scopes name a `task`; read them as its task scope. */
function upgradeLegacy(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!SCOPED_EVENT_TYPES.has(record['t']) || 'scope' in record || !('task' in record)) {
    return value;
  }
  const { task, ...rest } = record;
  return { ...rest, scope: { kind: 'task', task } };
}
