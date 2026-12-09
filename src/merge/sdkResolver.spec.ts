import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { createTestDriver } from '../../test/fakes/fakeDriver.js';
import { createFakeSession, type FakeSegment } from '../../test/fakes/fakeSession.js';
import { ConfigSchema } from '../config/configSchema.js';
import type { SpecrunEvent } from '../events/eventSchema.js';
import { createEventStore } from '../events/eventStore.js';
import { createStopRequest } from '../runner/stopRequest.js';
import type { MergeConflict, ResolverOutcome } from './resolver.js';
import { createSdkResolver } from './sdkResolver.js';

let dir: string;
const clock = createFakeClock(new Date('2026-12-09T09:00:00.000Z'));
const config = (): ReturnType<typeof ConfigSchema.parse> =>
  ConfigSchema.parse({
    verify: [{ name: 'typecheck', command: 'npm run typecheck' }],
    models: { strong: 'claude-opus-test' },
    transcriptsDir: join(dir, 'transcripts'),
  });

const conflict = (): MergeConflict => ({
  cwd: dir,
  branch: 'main',
  into: 'specrun/all',
  conflicts: ['src/invoice/format.ts'],
  again: 'specrun run --all',
  checks: ['npm run typecheck'],
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function resolveWith(
  segments: FakeSegment[],
  options: { stop?: ReturnType<typeof createStopRequest>; signal?: AbortSignal } = {},
): Promise<{
  outcome: ResolverOutcome;
  events: SpecrunEvent[];
  session: ReturnType<typeof createFakeSession>;
}> {
  const session = createFakeSession(segments);
  const store = createEventStore({ file: join(dir, 'events.jsonl'), runId: 'run-1', clock });
  const events: SpecrunEvent[] = [];
  const resolver = createSdkResolver({
    driver: createTestDriver({ repoRoot: dir, clock, session, ...options }),
    config: config(),
    log: (event) => {
      const logged = store.append(event);
      events.push(logged);
      return logged;
    },
  });
  expect(resolver.by).toBe('a specrun session');
  return { outcome: await resolver.resolve(conflict()), events, session };
}

describe('createSdkResolver', () => {
  it('resolves on the closing complete_task, without settle checks of its own', async () => {
    // The fake leaves the file untouched: markers and the merge are the verified merge's to check.
    const { outcome, events, session } = await resolveWith([{}]);

    expect(outcome).toEqual({ kind: 'resolved' });
    expect(session.inputs).toHaveLength(1);
    expect(session.inputs[0]).toMatchObject({ cwd: dir, model: 'claude-opus-test' });
    expect(session.inputs[0]?.resumeSessionId ?? null).toBeNull();
    expect(session.inputs[0]?.prompt).toContain(
      'specrun merges main into specrun/all. The merge stopped on conflicts in: src/invoice/format.ts',
    );
    expect(session.inputs[0]?.prompt).toContain('`npm run typecheck`');
    expect(events.filter((e) => e.t === 'session.started')).toMatchObject([
      { scope: { kind: 'merge' } },
    ]);
  });

  it('fails with the reason of a session that blocks', async () => {
    const { outcome } = await resolveWith([{ outcome: 'blocked' }]);
    expect(outcome).toEqual({ kind: 'failed', reason: 'cannot do it' });
  });

  it('ends stopped when a stop is requested during the session', async () => {
    const stop = createStopRequest();
    const { outcome } = await resolveWith(
      [{ outcome: 'interrupted', toolCall: null, inspect: () => stop.request() }],
      { stop },
    );
    expect(outcome).toEqual({ kind: 'ended', how: 'stopped' });
  });

  it('ends interrupted when the run is aborted during the session', async () => {
    const controller = new AbortController();
    const { outcome } = await resolveWith(
      [{ outcome: 'interrupted', toolCall: null, inspect: () => controller.abort() }],
      { signal: controller.signal },
    );
    expect(outcome).toEqual({ kind: 'ended', how: 'interrupted' });
  });
});
