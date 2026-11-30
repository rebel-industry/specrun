import { describe, expect, it } from 'vitest';
import { HistorySchema, type History } from '../archive/history.js';
import { improveMessage } from './improveMessage.js';

const history = (spec: string, title: string, projects: string[] = []): History =>
  HistorySchema.parse({
    version: 1,
    spec,
    title,
    archivedAt: '2026-01-01T00:00:00.000Z',
    commit: 'abc1234',
    projects,
    samples: [],
    deviations: [],
  });

const specs = [
  history('010-team-calendar', 'Team calendar'),
  history('009-invoice-export', 'Invoice export'),
];

describe('improveMessage', () => {
  it('is the command alone without merged specs', () => {
    expect(improveMessage([], '1a2b3c4d5e')).toBe('/specrun:improve-codebase-architecture');
  });

  it('lists the specs and the git range', () => {
    expect(improveMessage(specs, '1a2b3c4d5e6f')).toBe(
      [
        '/specrun:improve-codebase-architecture Focus hint — a starting point, not a limit:',
        'look first at the code the last 2 merged specs changed, and follow the friction',
        'wherever it leads.',
        '',
        'Specs, newest first:',
        '- 010-team-calendar — Team calendar',
        '- 009-invoice-export — Invoice export',
        'Their changes: git log --oneline --stat 1a2b3c4..HEAD',
      ].join('\n'),
    );
  });

  it('leaves the git line out without a range', () => {
    expect(improveMessage(specs, null)).not.toContain('Their changes');
  });

  it('shows the projects of a spec', () => {
    const message = improveMessage([history('011-billing', 'Billing', ['api', 'web'])], null);
    expect(message).toContain('- 011-billing — Billing [api, web]');
  });
});
