import { describe, expect, it } from 'vitest';
import { stamped } from './stamped.js';

// Local time: the stamp shows the clock of whoever reads the console.
const AT = new Date(2026, 11, 10, 7, 5, 9);

describe('stamped', () => {
  it('prefixes a line with the local clock time, as the run log does', () => {
    expect(stamped(AT, 'verify after the merge: typecheck → test …\n')).toBe(
      '07:05:09 verify after the merge: typecheck → test …\n',
    );
  });

  it('stamps every line of a report and leaves blank lines alone', () => {
    expect(stamped(AT, 'Closed demo\n  archived to docs/archive\n\nNothing was pushed\n')).toBe(
      '07:05:09 Closed demo\n07:05:09   archived to docs/archive\n\n07:05:09 Nothing was pushed\n',
    );
  });
});
