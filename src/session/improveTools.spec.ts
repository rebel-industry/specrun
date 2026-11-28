import { describe, expect, it } from 'vitest';
import { reportedImprovement } from '../../test/fixtures/improvements.js';
import { REPORT_IMPROVEMENTS_TOOL, createImproveTools } from './improveTools.js';
import { RECORDED_REPLY, SPECRUN_SERVER, type ToolCall } from './specrunTools.js';

function setup(): { calls: ToolCall[]; report: (args: unknown) => Promise<unknown> } {
  const calls: ToolCall[] = [];
  const { tools } = createImproveTools((recorded) => calls.push(recorded));
  const definition = tools.find((t) => t.name === 'report_improvements');
  if (definition === undefined) throw new Error('no report_improvements tool');
  return { calls, report: (args) => definition.handler(args) };
}

const recorded = { content: [{ type: 'text', text: RECORDED_REPLY }] };

describe('createImproveTools', () => {
  it('registers report_improvements only, on the specrun server', () => {
    const { server, allowedTools, tools } = createImproveTools(() => {});
    expect(server.name).toBe(SPECRUN_SERVER);
    expect(tools.map((t) => `mcp__${SPECRUN_SERVER}__${t.name}`)).toEqual([
      REPORT_IMPROVEMENTS_TOOL,
    ]);
    expect(allowedTools).toEqual([REPORT_IMPROVEMENTS_TOOL]);
  });

  it('records a valid report in its order', async () => {
    const { calls, report } = setup();
    const improvements = [
      reportedImprovement(),
      reportedImprovement({ title: 'Merge the two prompt loaders', strength: 'speculative' }),
    ];
    expect(await report({ improvements })).toEqual(recorded);
    expect(calls).toEqual([{ tool: 'report_improvements', improvements }]);
  });

  it('records an empty report', async () => {
    const { calls, report } = setup();
    expect(await report({ improvements: [] })).toEqual(recorded);
    expect(calls).toEqual([{ tool: 'report_improvements', improvements: [] }]);
  });

  it.each<{ name: string; args: unknown; path: string }>([
    {
      name: 'an unknown strength',
      args: { improvements: [{ ...reportedImprovement(), strength: 'obvious' }] },
      path: 'improvements.0.strength',
    },
    {
      name: 'empty files',
      args: { improvements: [reportedImprovement({ files: [] })] },
      path: 'improvements.0.files',
    },
    {
      name: 'an unknown size',
      args: { improvements: [{ ...reportedImprovement(), size: 'XXL' }] },
      path: 'improvements.0.size',
    },
    {
      name: 'a missing spec',
      args: { improvements: [{ ...reportedImprovement(), spec: undefined }] },
      path: 'improvements.0.spec',
    },
  ])('rejects $name with a message, recording nothing', async ({ args, path }) => {
    const { calls, report } = setup();
    expect(await report(args)).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining(`${path}: `) }],
    });
    expect(calls).toEqual([]);
  });
});
