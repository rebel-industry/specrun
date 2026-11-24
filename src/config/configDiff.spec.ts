import { describe, expect, it } from 'vitest';
import { describeDiff, diffConfig, isEmptyDiff } from './configDiff.js';
import { ConfigSchema } from './configSchema.js';

const config = (overrides: Record<string, unknown> = {}): ReturnType<typeof ConfigSchema.parse> =>
  ConfigSchema.parse({ verify: [{ name: 'check', command: 'true' }], ...overrides });

describe('diffConfig', () => {
  it('finds no change between equal configs', () => {
    expect(isEmptyDiff(diffConfig(config(), config()))).toBe(true);
  });

  it('names added, removed and changed verify steps, final ones marked', () => {
    const before = config({
      verify: [
        { name: 'check', command: 'true' },
        { name: 'lint', command: 'lint' },
      ],
      verifyFinal: [{ name: 'all', command: 'all' }],
    });
    const after = config({
      verify: [
        { name: 'check', command: 'npm run check' },
        { name: 'test', command: 'test' },
      ],
    });
    const diff = diffConfig(before, after);
    expect(diff).toEqual({
      addedSteps: ['test'],
      removedSteps: ['lint', 'all (final)'],
      changedSteps: ['check'],
      setupChanged: false,
      otherKeys: [],
    });
    expect(describeDiff(diff)).toEqual([
      'verify steps added: test',
      'verify steps removed: lint, all (final)',
      'verify steps changed: check',
    ]);
  });

  it('reports setup and other keys', () => {
    const diff = diffConfig(config(), config({ setup: 'npm ci', limits: { sessionMinLeft: 5 } }));
    expect(diff.setupChanged).toBe(true);
    expect(diff.otherKeys).toEqual(['limits']);
    expect(describeDiff(diff)).toEqual(['setup changed', 'other keys changed: limits']);
  });
});
