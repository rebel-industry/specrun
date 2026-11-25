import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../../src/config/configSchema.js';

/** Writes a valid ADR `<adrDir>/<id>.md`; its keywords are the id's words plus `format`. */
export function writeAdr(
  repoRoot: string,
  config: Pick<Config, 'adrDir'>,
  id: string,
  title: string,
): void {
  mkdirSync(join(repoRoot, config.adrDir), { recursive: true });
  writeFileSync(
    join(repoRoot, config.adrDir, `${id}.md`),
    [
      '---',
      `id: ${id}`,
      `title: ${title}`,
      'status: accepted',
      'date: 2026-11-01',
      `keywords: [${[...id.split('-'), 'format'].join(', ')}]`,
      '---',
      '## Context',
      '## Options considered',
      '## Decision',
      '## Consequences',
      '',
    ].join('\n'),
  );
}

/** Writes an ADR with the given status that belongs to `specs`. */
export function writeAdrOfSpecs(
  repoRoot: string,
  config: Pick<Config, 'adrDir'>,
  id: string,
  status: 'proposed' | 'accepted' | 'rejected',
  specs: string[],
): void {
  mkdirSync(join(repoRoot, config.adrDir), { recursive: true });
  writeFileSync(
    join(repoRoot, config.adrDir, `${id}.md`),
    [
      '---',
      `id: ${id}`,
      `title: Use ${id.replaceAll('-', ' ')}`,
      `status: ${status}`,
      'date: 2026-11-01',
      `keywords: [${[...id.split('-'), 'format'].slice(0, 8).join(', ')}]`,
      `specs: [${specs.join(', ')}]`,
      '---',
      '## Context',
      '## Options considered',
      '## Decision',
      '## Consequences',
      '',
    ].join('\n'),
  );
}
