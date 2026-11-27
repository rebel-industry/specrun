import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { UsageSnapshot, UsageWindow } from './usage.js';

/** Relative to the home dir, next to the global config: accounts are per machine, not per repo. */
export const USAGE_STORE_FILE = '.specrun/usage.json';

/** What is known about one account's plan usage, from any specrun command. */
export type StoredUsage = { snapshot: UsageSnapshot | null; blockedUntil: Date | null };

/**
 * Plan usage of the accounts shared by every specrun command on the machine (runs, `accounts`,
 * the account choice of plan / review / conflict sessions). Never throws: usage data is a hint,
 * a broken file must not stop any work.
 */
export interface UsageStore {
  read: () => ReadonlyMap<string, StoredUsage>;
  recordSnapshot: (account: string, snapshot: UsageSnapshot) => void;
  /** A usage limit was hit: the account can't work before `until`. */
  recordBlock: (account: string, until: Date) => void;
}

/** For callers that keep usage to themselves (tests, a run without a home dir). */
export const NO_USAGE_STORE: UsageStore = {
  read: () => new Map(),
  recordSnapshot: () => undefined,
  recordBlock: () => undefined,
};

const IsoDateSchema = z.iso.datetime({ offset: true });

const WindowSchema = z.object({
  leftPercent: z.number(),
  resetsAt: IsoDateSchema.nullable(),
});

const EntrySchema = z.object({
  snapshot: z
    .object({
      session: WindowSchema.nullable(),
      weekly: WindowSchema.nullable(),
      source: z.enum(['event', 'probe']),
      at: IsoDateSchema,
      rejected: z.boolean(),
    })
    .nullable(),
  blockedUntil: IsoDateSchema.nullable(),
});

const FileSchema = z.object({ accounts: z.record(z.string(), EntrySchema) });
type StoredFile = z.infer<typeof FileSchema>;
type StoredEntry = z.infer<typeof EntrySchema>;

export interface UsageStoreDeps {
  homedir: () => string;
  now: () => Date;
  onWarning: (message: string) => void;
}

export function createUsageStore(deps: UsageStoreDeps): UsageStore {
  const file = join(deps.homedir(), USAGE_STORE_FILE);
  // One warning per store: a broken file would otherwise warn on every write.
  let warned = false;
  const warn = (message: string): void => {
    if (warned) return;
    warned = true;
    deps.onWarning(`~/${USAGE_STORE_FILE}: ${message}`);
  };

  const load = (): StoredFile => {
    if (!existsSync(file)) return { accounts: {} };
    try {
      const parsed = FileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      if (parsed.success) return parsed.data;
      warn('invalid, ignored');
    } catch (error) {
      warn(`unreadable, ignored (${errorMessage(error)})`);
    }
    return { accounts: {} };
  };

  // Read, merge and replace in one go, so a concurrent writer loses at most its own update.
  const update = (account: string, change: (entry: StoredEntry) => StoredEntry): void => {
    try {
      const stored = load();
      const entry = stored.accounts[account] ?? { snapshot: null, blockedUntil: null };
      stored.accounts[account] = dropExpiredBlock(change(entry), deps.now());
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(stored, null, 2)}\n`);
      renameSync(temp, file);
    } catch (error) {
      warn(`could not be written (${errorMessage(error)})`);
    }
  };

  return {
    read: () =>
      new Map(
        Object.entries(load().accounts).map(([name, entry]) => [name, fromStored(entry)] as const),
      ),
    recordSnapshot: (account, snapshot) =>
      update(account, (entry) => {
        // An older reading (e.g. a run that probed before another command) never replaces a newer one.
        const known = entry.snapshot === null ? null : new Date(entry.snapshot.at);
        if (known !== null && known > snapshot.at) return entry;
        return { ...entry, snapshot: toStoredSnapshot(snapshot) };
      }),
    recordBlock: (account, until) =>
      update(account, (entry) => {
        const known = entry.blockedUntil === null ? null : new Date(entry.blockedUntil);
        if (known !== null && known >= until) return entry;
        return { ...entry, blockedUntil: until.toISOString() };
      }),
  };
}

function dropExpiredBlock(entry: StoredEntry, now: Date): StoredEntry {
  if (entry.blockedUntil === null || new Date(entry.blockedUntil) > now) return entry;
  return { ...entry, blockedUntil: null };
}

function toStoredWindow(window: UsageWindow | null): z.infer<typeof WindowSchema> | null {
  if (window === null) return null;
  return { leftPercent: window.leftPercent, resetsAt: window.resetsAt?.toISOString() ?? null };
}

function toStoredSnapshot(snapshot: UsageSnapshot): NonNullable<StoredEntry['snapshot']> {
  return {
    session: toStoredWindow(snapshot.session),
    weekly: toStoredWindow(snapshot.weekly),
    source: snapshot.source,
    at: snapshot.at.toISOString(),
    rejected: snapshot.rejected,
  };
}

function fromStoredWindow(window: z.infer<typeof WindowSchema> | null): UsageWindow | null {
  if (window === null) return null;
  return {
    leftPercent: window.leftPercent,
    resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt),
  };
}

function fromStored(entry: StoredEntry): StoredUsage {
  const snapshot = entry.snapshot;
  return {
    snapshot:
      snapshot === null
        ? null
        : {
            session: fromStoredWindow(snapshot.session),
            weekly: fromStoredWindow(snapshot.weekly),
            source: snapshot.source,
            at: new Date(snapshot.at),
            rejected: snapshot.rejected,
          },
    blockedUntil: entry.blockedUntil === null ? null : new Date(entry.blockedUntil),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
