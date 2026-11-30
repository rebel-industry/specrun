import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeClock } from '../../test/fakes/fakeClock.js';
import { createFakeQuery } from '../../test/fakes/fakeQuery.js';
import { reportedImprovement } from '../../test/fixtures/improve.js';
import {
  assistantMessage,
  initMessage,
  resultSuccess,
  toolResultMessage,
} from '../../test/fixtures/sdkMessages.js';
import type { SegmentInput } from './agentSession.js';
import { REPORT_IMPROVEMENTS_TOOL, createImproveTools } from './improveTools.js';
import { IMPROVE_SESSION_TOOLS, createImproveSdkSession, createSdkSession } from './sdkSession.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specrun-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function segmentInput(): SegmentInput {
  return {
    prompt: 'Look for improvements',
    cwd: '/work/tree',
    model: 'opus',
    maxTurns: 150,
    resumeSessionId: null,
    previous: null,
    transcriptFile: (sessionId) => join(dir, 'improve', `${sessionId}-1.jsonl.gz`),
    signal: new AbortController().signal,
    env: null,
    compaction: null,
  };
}

const clock = createFakeClock(new Date('2026-11-28T00:00:00Z'));

describe('createImproveSdkSession', () => {
  it('passes only Read, Bash and report_improvements', async () => {
    const fake = createFakeQuery([[initMessage(), resultSuccess()]]);
    await createImproveSdkSession({ query: fake.query, clock }).run(segmentInput(), {});
    const options = fake.calls[0]?.options;
    expect(options?.tools).toEqual(['Read', 'Bash']);
    expect(options?.allowedTools).toEqual(['Read', 'Bash', REPORT_IMPROVEMENTS_TOOL]);
    expect(options?.mcpServers?.['specrun']).toBeDefined();
  });

  it('classifies a report as completed', async () => {
    const improvements = [reportedImprovement()];
    const fake = createFakeQuery(
      [
        [
          initMessage({ tools: [...IMPROVE_SESSION_TOOLS] }),
          assistantMessage({
            toolUses: [{ name: REPORT_IMPROVEMENTS_TOOL, input: { improvements } }],
          }),
          toolResultMessage(),
          resultSuccess(),
        ],
      ],
      { tools: createImproveTools },
    );
    const session = createSdkSession({
      query: fake.query,
      tools: IMPROVE_SESSION_TOOLS,
      createTools: fake.createTools,
      clock,
    });
    const result = await session.run(segmentInput(), {});
    expect(result).toMatchObject({
      outcome: 'completed',
      toolCall: { tool: 'report_improvements', improvements },
      error: null,
    });
  });

  it('ends without a report as no-call', async () => {
    const fake = createFakeQuery(
      [[initMessage(), assistantMessage({ text: 'Explored.' }), resultSuccess()]],
      { tools: createImproveTools },
    );
    const session = createSdkSession({
      query: fake.query,
      tools: IMPROVE_SESSION_TOOLS,
      createTools: fake.createTools,
      clock,
    });
    const result = await session.run(segmentInput(), {});
    expect(result).toMatchObject({ outcome: 'no-call', toolCall: null });
  });
});
