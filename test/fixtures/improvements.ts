import type { ReportedImprovement } from '../../src/session/specrunTools.js';

/** A valid improvement as the improve session reports it. */
export function reportedImprovement(
  overrides: Partial<ReportedImprovement> = {},
): ReportedImprovement {
  return {
    spec: '008-improve',
    title: 'Deepen the session module behind one tool registry',
    files: ['src/session/sdkSession.ts', 'src/session/specrunTools.ts'],
    features: ['run/orchestration'],
    problem: 'Each session kind wires its MCP server and built-in tools by hand.',
    solution: 'One registry maps a session kind to its tools; sdkSession asks it.',
    benefit: 'A new session kind is one entry; callers learn one interface.',
    sketch: { before: 'runner -> sdkSession -> specrunTools', after: 'runner -> sessionKinds' },
    strength: 'worth-exploring',
    size: 'M',
    deviations: ['3f9a1c2b7d4e'],
    ...overrides,
  };
}
