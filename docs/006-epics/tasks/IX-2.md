# IX-2 — Feature keywords and adrs, ADR and reference checks

Phase 1 · Needs: IX-1 · Implements: IXD-7, IXD-8 (except the index rules)

Feature docs get `keywords` and `adrs`. The feature map README rows keep their summary for the
index. A new pure ADR check validates what spans files: lifecycle, references and spec names.
The CLI wiring comes in IX-4.

## Decisions

- **IXD-7** — Feature frontmatter gains `keywords` (optional array of non-empty strings) and
  `adrs` (ADR ids, default `[]`). A feature's index summary is the **Summary** column of its row
  in the feature map README.
- **IXD-8** (the rules of this task; the index rules come in IX-4):
  - **Errors:**
    - `status: superseded` without `superseded_by`;
    - `superseded_by` on any other status;
    - `superseded_by` naming an unknown ADR, itself, or a `rejected` ADR;
    - a `proposed` ADR with empty `specs:`;
    - a feature `adrs:` entry naming an unknown ADR.
  - **Warnings:**
    - an ADR `specs:` entry that is not a known spec (same text as the feature one);
    - a feature doc with no `keywords`, or a count outside 3–8.
- **IXD-5** — `accepted` → `superseded` (with `superseded_by`). Rejected ADRs stay.
- Existing feature maps must keep passing. Keywords are never an error on a feature doc.

## Read first

- `src/features/featureSchema.ts` — `FeatureFrontmatterSchema` to extend
- `src/features/loadFeatureMap.ts` — `FeatureIndexRow`, `parseRows`: keep the third cell as
  `summary`
- `src/features/checkFeatureMap.ts` — `checkFeatureMap`, `CheckFeatureMapInput`: the `specs`
  warning text and the error/warning helpers to mirror
- `src/features/checkFeatureMap.spec.ts` — `doc()`/`validMap()` helpers, the case pattern
- `src/features/loadFeatureMap.spec.ts` — README fixture and rows assertion (gains `summary`)
- `plugin/skills/feature-map/templates/feature.md` — add `keywords: []` and `adrs: []` to the
  template frontmatter

## Changes

- `featureSchema.ts`:
  - `keywords: z.array(z.string().min(1)).optional()`;
  - `adrs` as an array of ADR ids, using the id pattern from the ADR schema (IX-1), default `[]`.
- `loadFeatureMap.ts`: `FeatureIndexRow.summary` (string, the third cell trimmed).
- `checkFeatureMap.ts`:
  - `CheckFeatureMapInput` gains `adrIds: string[]` (empty when the repo has no ADRs);
  - error on an unknown `adrs:` entry: `adrs: unknown ADR "<id>"`;
  - warnings `no keywords (expected 3–8)` and `<n> keywords, expected 3–8`.
- New `src/adr/checkAdrs.ts`:
  - `checkAdrs(set, { knownSpecs, specsDir }): Problem[]`, pure;
  - starts with `set.problems`, then adds the IXD-8 rules above for ADRs with valid frontmatter;
  - messages name the field, e.g. `superseded_by: ADR "x" is rejected`;
  - the `specs` warning reads `specs: "<name>" not found under <specsDir>/ or its archive`.
- New `src/adr/checkAdrs.spec.ts`.
- `src/cli/commands/features.ts` must still compile. Pass `adrIds: []` there for now; IX-4
  rewires it.

## Done when

- Tests cover every rule above, one case each. The `adrs` checks run with ADR ids present and
  with them empty.
- `loadFeatureMap.spec.ts` asserts the summary of the rows (expected change).
- `checkFeatureMap.spec.ts`:
  - "accepts a fully valid map" stays green once its fixture has 3 keywords (expected change);
  - a new case asserts that a doc without keywords gives exactly one warning.
- The other existing cases in `src/features/` pass unchanged.
