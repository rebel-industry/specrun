import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config } from '../config/configSchema.js';
import { runInteractive, type InteractiveRunner } from '../process/run.js';
import type { SessionAccountSeams } from './accountsFor.js';
import { systemClock } from '../limits/clock.js';
import { isProcessAlive } from '../runner/lock.js';
import { createVerifyLock, verifyLockFile, type VerifyLock } from '../verify/verifyLock.js';
import { createTerminalPrompter, type Prompter } from './prompter.js';

/** What every command needs from its surroundings; tests pass temp dirs and capturing writers. */
export interface CliDeps {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  /** Both stdin and stdout are terminals, so questions can be asked. */
  interactive: boolean;
  prompter: () => Prompter;
  /** Where `~/.specrun/config.json` lives; tests point it into a temp dir. */
  homedir: () => string;
  /** The seam to Claude Code on this terminal; tests replace `launch` and the account seams. */
  claudeCode: { launch: InteractiveRunner; accounts?: SessionAccountSeams };
}

export function defaultCliDeps(): CliDeps {
  return {
    cwd: process.cwd(),
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    env: process.env,
    now: () => new Date(),
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    prompter: () => createTerminalPrompter(),
    homedir,
    claudeCode: { launch: runInteractive },
  };
}

/** CTD-11: the machine-wide verify lock under the home folder; only the CLI builds it. */
export function machineVerifyLock(deps: Pick<CliDeps, 'homedir'>): VerifyLock {
  return createVerifyLock({
    file: verifyLockFile(deps.homedir()),
    pid: process.pid,
    isAlive: isProcessAlive,
    clock: systemClock,
  });
}
