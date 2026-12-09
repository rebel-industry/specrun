import { readFileSync } from 'node:fs';
import type { SessionScope, SpecrunEvent } from '../events/eventSchema.js';
import type { EventStore } from '../events/eventStore.js';
import { readTranscript } from '../session/transcript.js';
import { analyzeSession, testPatternsFor } from './analyzeSession.js';
import { ANALYZER_VERSION } from './metricsSchema.js';
import { parseReadFirst } from './readFirst.js';

export interface RecordAnalyticsInput {
  store: Pick<EventStore, 'append'>;
  transcriptFile: string;
  scope: SessionScope;
  sessionId: string;
  segment: number;
  /** Why the segment started; `verify-fix` makes every turn a fix turn. */
  reason: string;
  /** Null for a session without a brief (improve, merge): no adherence section. */
  briefPath: string | null;
  /** The project's verify commands: running them counts as testing. */
  verifyCommands: readonly string[];
}

/** Reads the transcript, analyzes it and appends the `analytics.session` event; throws on failure. */
export function recordAnalytics(input: RecordAnalyticsInput): SpecrunEvent {
  const messages = readTranscript(input.transcriptFile);
  let readFirst: string[] | null = null;
  if (input.briefPath !== null) {
    try {
      readFirst = parseReadFirst(readFileSync(input.briefPath, 'utf8'));
    } catch {
      // A missing brief only costs the adherence section.
      readFirst = null;
    }
  }
  const metrics = analyzeSession(messages, {
    readFirst,
    testPatterns: testPatternsFor(input.verifyCommands),
    fixFromTurn: input.reason === 'verify-fix' ? 1 : Number.POSITIVE_INFINITY,
  });
  return input.store.append({
    t: 'analytics.session',
    scope: input.scope,
    sessionId: input.sessionId,
    segment: input.segment,
    analyzerVersion: ANALYZER_VERSION,
    metrics,
  });
}
