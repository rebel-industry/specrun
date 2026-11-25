// RBD-13: session errors worth retrying within the run (overload, network, missing result).

/** Waits before retry 1, 2, …; the last value repeats. */
export const TRANSIENT_WAITS_MS: readonly number[] = [60_000, 300_000];

// Rate-limit texts are deliberately absent: the `limit` outcome has its own handling.
const TRANSIENT_TEXT = new RegExp(
  [
    'overloaded',
    'api_error',
    '\\b(?:500|502|503|504|529)\\b',
    'ECONNRESET',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'socket hang up',
    'fetch failed',
    'The session ended without a result\\.',
  ].join('|'),
  'i',
);

export function isTransientError(text: string): boolean {
  return TRANSIENT_TEXT.test(text);
}
