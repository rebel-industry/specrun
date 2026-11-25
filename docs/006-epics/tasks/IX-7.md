# IX-7 — Close and unshelve refuse proposed ADRs

Phase 2 · Needs: IX-1 · Implements: IXD-6, IXD-14

No decision reaches the target branch unreviewed: close refuses while an ADR of the spec is still
`proposed`, unless `--force`.

## Decisions

- **IXD-6** — An ADR belongs to spec X when its `specs:` lists X. Review and close use only this
  rule; no git history is consulted.
- **IXD-14** — `specrun close`, `close --all` and an unshelve that merges refuse while an ADR of
  a closed spec is `proposed` (read from where the spec is loaded), before anything is touched.
  - Message: `Cannot close <spec>: <n> ADR still proposed (<ids>).` (`ADRs` for n > 1).
  - Hint: ``Run `specrun review <spec>` first, or close with --force.``
  - `--force` skips this refusal as well, and the command prints
    `warning: closing with <n> ADR still proposed (<ids>)`.
- Mockup:

  ```
  $ specrun close 011-quests
  ✗ Cannot close 011-quests: 1 ADR still proposed (quest-state-machine).
    Run `specrun review 011-quests` first, or close with --force.
  ```

## Read first

- `src/archive/closeSpec.ts` — `closeSpec`: the refusals before `mergeInto` (unfinished-tasks
  check on `options.force`); `base` is where the spec is loaded
- `src/archive/closeAll.ts` — the same check for the shared branch (around line 60)
- `src/archive/unshelveSpec.ts` — the `options.merge && !options.force` check (around line 206)
- `src/adr/loadAdrs.ts` (IX-1) — `loadAdrs(root, config)`
- `src/cli/commands/close.ts`, `src/cli/commands/unshelve.ts` — how results and warnings reach
  the terminal; `--force` help texts
- `src/archive/closeSpec.spec.ts` — refusal test pattern

## Changes

- New `src/adr/proposedAdrs.ts`: `proposedAdrsOf(root, config, specs): string[]`. It returns the
  sorted ids of ADRs with valid frontmatter, `status: proposed` and a `specs:` entry among
  `specs`, read from `root`. Return `[]` without `adrDir`.
- `closeSpec`, `closeAll` (every member spec, from the shared worktree) and the merging unshelve
  (from where it restores the spec):
  - throw a `SpecrunError` with the IXD-14 message and hint before any change;
  - with `force`, carry the ids in the result (e.g. `proposedAdrs: string[]`), so the CLI prints
    the warning;
  - for close --all, the message names each spec with its ADR ids.
- `--force` help texts: "close although tasks are unfinished or ADRs proposed".
- Tests in `closeSpec.spec.ts`, `closeAll.spec.ts`, `unshelveSpec.spec.ts`, plus a small
  `proposedAdrs.spec.ts`.

## Done when

- The following are covered by tests:
  - refusal with exact message and hint, with nothing merged;
  - `--force` merges and reports the ids;
  - accepted, rejected or other-spec ADRs don't block;
  - no `adrDir` → no change in behaviour.
- The existing close, close --all and unshelve cases pass unchanged.
