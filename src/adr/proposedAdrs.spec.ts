import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAdrOfSpecs } from '../../test/fixtures/adr.js';
import { ConfigSchema } from '../config/configSchema.js';
import { proposedAdrsOf, proposedAdrsWarning, refuseProposedAdrs } from './proposedAdrs.js';

const config = ConfigSchema.parse({ verify: [{ name: 'ok', command: 'true' }] });
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'specrun-proposed-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('proposedAdrsOf', () => {
  it('returns sorted ids of proposed ADRs of the given specs only', () => {
    writeAdrOfSpecs(root, config, 'zone-map', 'proposed', ['011-quests']);
    writeAdrOfSpecs(root, config, 'quest-state-machine', 'proposed', ['011-quests', '012-loot']);
    writeAdrOfSpecs(root, config, 'loot-tables', 'proposed', ['012-loot']);
    writeAdrOfSpecs(root, config, 'npc-dialogue', 'accepted', ['011-quests']);
    writeAdrOfSpecs(root, config, 'old-saves', 'rejected', ['011-quests']);

    expect(proposedAdrsOf(root, config, ['011-quests'])).toEqual([
      'quest-state-machine',
      'zone-map',
    ]);
  });

  it('returns [] without an ADR folder', () => {
    expect(proposedAdrsOf(root, config, ['011-quests'])).toEqual([]);
  });
});

describe('refuseProposedAdrs', () => {
  it('throws the message and hint, singular and plural', () => {
    expect(() =>
      refuseProposedAdrs([{ spec: '011-quests', ids: ['quest-state-machine'] }], false),
    ).toThrow(
      expect.objectContaining({
        summary: 'Cannot close 011-quests: 1 ADR still proposed (quest-state-machine).',
        details: ['Run `specrun review 011-quests` first, or close with --force.'],
      }),
    );
    expect(() => refuseProposedAdrs([{ spec: 'a', ids: ['x', 'y'] }], false)).toThrow(
      'Cannot close a: 2 ADRs still proposed (x, y).',
    );
  });

  it('returns the ids with force and warns', () => {
    const ids = refuseProposedAdrs([{ spec: 'a', ids: ['x'] }], true);
    expect(ids).toEqual(['x']);
    expect(proposedAdrsWarning(ids)).toBe('warning: closing with 1 ADR still proposed (x)');
    expect(proposedAdrsWarning([])).toBeNull();
  });
});
