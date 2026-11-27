import type { AccountUsage, AccountVerdict } from './policy.js';

/** Relative, so it reads the same in every time zone (MAD-19): `45m`, `1h 30m`, `3d 0h`. */
export function formatDuration(from: Date, to: Date): string {
  const minutes = Math.max(0, Math.round((to.getTime() - from.getTime()) / 60_000));
  if (minutes >= 60 * 24)
    return `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${minutes}m`;
}

function resets(resetsAt: Date | null, now: Date): string {
  return resetsAt === null ? '' : ` (resets in ${formatDuration(now, resetsAt)})`;
}

/** Why an account can't work right now, e.g. `week 2% left (resets in 2d 4h)`; null when it can. */
export function describeVerdict(
  usage: AccountUsage,
  verdict: AccountVerdict,
  now: Date,
): string | null {
  switch (verdict.action) {
    case 'go':
      return null;
    case 'skip': {
      const left = Math.round(usage.snapshot?.weekly?.leftPercent ?? 0);
      return `week ${left}% left${resets(verdict.resetsAt, now)}`;
    }
    case 'wait': {
      if (verdict.reason === 'limit-hit') return `limit hit${resets(verdict.until, now)}`;
      const session = usage.snapshot?.session ?? null;
      const left = Math.round(session?.leftPercent ?? 0);
      return `5h ${left}% left${resets(session?.resetsAt ?? null, now)}`;
    }
  }
}
