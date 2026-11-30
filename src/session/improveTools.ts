import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { ImprovementSchema } from '../events/eventSchema.js';
import {
  RECORDED_REPLY,
  SPECRUN_SERVER,
  invalid,
  reply,
  type SpecrunToolDefinition,
  type SpecrunTools,
  type ToolCall,
} from './specrunTools.js';

export const REPORT_IMPROVEMENTS_TOOL = 'mcp__specrun__report_improvements';

// The event schema stays the single definition of an improvement; the tool only adds the spec.
// Mapping an unknown spec to the run's last one is the caller's job: it knows the run's specs.
const ReportedImprovementSchema = ImprovementSchema.extend({
  spec: z.string().min(1).describe("The run's spec the improvement belongs to"),
});

export const ReportImprovementsInputSchema = z.object({
  improvements: z
    .array(ReportedImprovementSchema)
    .describe(
      'Every improvement you found, strongest first; an empty list when there is none. ' +
        'strength: strong · worth-exploring · speculative; size: XS · S · M · L · XL; ' +
        'sketch: ASCII before/after; deviations: ids of the deviations it explains',
    ),
});

/** The `specrun` MCP server of an improve session: only `report_improvements` (IMD-13). */
export function createImproveTools(onCall: (call: ToolCall) => void): SpecrunTools {
  // Re-validated like the task tools: the SDK's inferred args don't model the schema exactly.
  const reportImprovements: SpecrunToolDefinition = {
    name: 'report_improvements',
    description:
      'Call once when you are done exploring, with every improvement you found (also an empty list).',
    handler: async (args) => {
      const parsed = ReportImprovementsInputSchema.safeParse(args);
      if (!parsed.success) return invalid(parsed.error);
      onCall({ tool: 'report_improvements', improvements: parsed.data.improvements });
      return reply(RECORDED_REPLY);
    },
  };
  return {
    server: createSdkMcpServer({
      name: SPECRUN_SERVER,
      version: '1.0.0',
      tools: [
        tool(
          reportImprovements.name,
          reportImprovements.description,
          ReportImprovementsInputSchema.shape,
          reportImprovements.handler,
        ),
      ],
    }),
    allowedTools: [REPORT_IMPROVEMENTS_TOOL],
    tools: [reportImprovements],
  };
}
