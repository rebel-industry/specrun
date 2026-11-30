import type { SignalHandlers } from './runExecutor.js';

/** Registers the SIGINT and SIGTERM handlers; returns the unregister function. */
export type SignalSource = (handlers: SignalHandlers) => () => void;

export function processSignals({ interrupt, terminate }: SignalHandlers): () => void {
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  return () => {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  };
}

/**
 * CTD-13: aborts a signal on SIGINT/SIGTERM while `work` runs and unregisters the handlers
 * afterwards, whatever the outcome.
 */
export async function withAbortOnSignal<T>(
  work: (signal: AbortSignal) => Promise<T>,
  onSignal: SignalSource = processSignals,
): Promise<T> {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  const unregister = onSignal({ interrupt: abort, terminate: abort });
  try {
    return await work(controller.signal);
  } finally {
    unregister();
  }
}
