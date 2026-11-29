import { createStopRequest, type StopRequest } from '../runner/stopRequest.js';

/** What the user can do to a running `specrun run`: Ctrl+C / SIGINT, and the dashboard's keys. */
export interface RunControls {
  readonly stop: StopRequest;
  /** Ctrl+C: the first asks to stop after the current task, the next one aborts right away. */
  interrupt(): void;
  requestStop(): void;
  cancelStop(): void;
  /** Whether the improve step is on; null when it can't be toggled (e.g. a rerun). */
  improve(): boolean | null;
  /** True while `i` still has an effect: togglable and the improve step has not started. */
  improveOpen(): boolean;
  toggleImprove(): void;
  /** The improve step started: later toggles are ignored. */
  lockImprove(): void;
}

export interface RunControlsDeps {
  abort: () => void;
  log: (message: string) => void;
  /** Initial value of "improve after run"; null when it can't be toggled. */
  improve?: boolean | null;
}

export function createRunControls(deps: RunControlsDeps): RunControls {
  const stop = createStopRequest();
  let improve = deps.improve ?? null;
  let improveLocked = false;
  const requestStop = (): void => {
    if (stop.requested) return;
    stop.request();
    deps.log(
      '⏹ stop requested — the current task finishes, no new one starts (Ctrl+C again: interrupt now)',
    );
  };
  return {
    stop,
    interrupt() {
      if (!stop.requested) return requestStop();
      deps.log('interrupting now — the task resumes on the next run');
      deps.abort();
    },
    requestStop,
    improve: () => improve,
    improveOpen: () => improve !== null && !improveLocked,
    toggleImprove() {
      if (improve === null || improveLocked) return;
      improve = !improve;
      deps.log(`improve after run: ${improve ? 'on' : 'off'}`);
    },
    lockImprove() {
      improveLocked = true;
    },
    cancelStop() {
      if (!stop.requested) return;
      stop.cancel();
      deps.log('stop cancelled — the run goes on');
    },
  };
}
