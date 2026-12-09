import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Config } from '../config/configSchema.js';
import type { NewEvent, SpecrunEvent } from '../events/eventSchema.js';
import { appendEvents, completeEvent, EVENTS_FILE } from '../events/eventStore.js';
import type { Git } from '../git/git.js';
import type { Clock } from '../limits/clock.js';
import { SPEC_FILE, specDir } from '../spec/loadSpec.js';
import type { RunReporter } from './reporter.js';

export const MERGE_LOG_SUBJECT = 'chore(specrun): run --all merge session log';

export interface MergeSessionLog {
  /** Stamps the event, forwards it to the reporter at once and keeps it for `write`. */
  log(event: NewEvent): SpecrunEvent;
  /**
   * Appends the kept events to the log of every spec whose folder holds `tasks.yaml` in `cwd`
   * and commits those files in one commit; nothing to append, no commit.
   */
  write(target: { cwd: string; config: Config; specs: readonly string[]; git: Git }): Promise<void>;
}

/**
 * DSD-10: while the merge is in progress no spec log can take the merge session's events — the
 * merge commit would carry them — so they are kept in memory until the merge is committed or
 * aborted.
 */
export function createMergeSessionLog(deps: {
  runId: string;
  clock: Clock;
  reporter: RunReporter;
}): MergeSessionLog {
  const events: SpecrunEvent[] = [];
  return {
    log(event) {
      const complete = completeEvent(event, deps.runId, deps.clock.now());
      events.push(complete);
      deps.reporter.event(complete);
      return complete;
    },
    async write({ cwd, config, specs, git }) {
      if (events.length === 0) return;
      const files = specs
        .map((name) => specDir(cwd, config, name))
        .filter((dir) => existsSync(join(dir, SPEC_FILE)))
        .map((dir) => join(dir, EVENTS_FILE));
      if (files.length === 0) return;
      const onWarning = (message: string): void => deps.reporter.log('warn', message);
      for (const file of files) appendEvents(file, events, { onWarning });
      await git.commitPaths(
        { subject: MERGE_LOG_SUBJECT, body: '', trailers: config.commitTrailers },
        files.map((file) => relative(cwd, file)),
      );
    },
  };
}
