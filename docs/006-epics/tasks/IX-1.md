# IX-1 — ADR model: config keys, schema and loader

Phase 1 · Needs: — · Implements: IXD-3, IXD-4, IXD-5

Add the two config keys and a new `src/adr/` module that reads `<adrDir>/*.md` into a typed
model, without judging the ADRs. The cross-reference rules come in IX-2; this task only
parses files and reports the problems of a single file.

## Decisions

- **IXD-3** — `adrDir` (default `specrun/adr`, constant `DEFAULT_ADR_DIR`) and `indexFile`
  (default `specrun/INDEX.md`, constant `DEFAULT_INDEX_FILE`), both repo-relative strings in
  `ConfigSchema` next to `featuresDir`. A missing `adrDir` folder means the repo has no ADRs.
- **IXD-4** — One file per ADR, `<adrDir>/<id>.md`. **Id = kebab-case slug = file name**, no
  numbers (`^[a-z0-9]+(-[a-z0-9]+)*$`). Every `.md` directly in `adrDir` except `README.md` is an
  ADR; files in subfolders produce a warning and are skipped. Strict frontmatter:
  - `id` (= file name);
  - `title` (non-empty, phrased as the decision — it is the ADR's index summary);
  - `status` (`proposed` | `accepted` | `rejected` | `superseded`);
  - `date` (string `YYYY-MM-DD`);
  - `keywords` (3–8 non-empty strings);
  - `specs` (spec folder names, default `[]`);
  - `superseded_by` (ADR id, optional, may be null or empty).

  Required `##` sections, in this order: `Context`, `Options considered`, `Decision`,
  `Consequences`.

- **IXD-5** — `proposed` → `accepted` / `rejected`; `accepted` → `superseded` (with
  `superseded_by`). Agents create ADRs only as `proposed`. (The cross-ADR rules are checked in
  IX-2; here only the schema.)
- Side effect: the `yaml` package's default schema reads `date: 2026-11-23` as a string. Validate
  the string and cover an unquoted date in a test.

## Read first

- `src/config/configSchema.ts` — `DEFAULT_FEATURES_DIR`, `featuresDir` key: pattern for the two
  new keys
- `src/config/configSchema.spec.ts` — defaults test to extend
- `src/features/featureSchema.ts` — `KEBAB`, `FeatureFrontmatterSchema`: pattern for the ADR
  schema
- `src/features/loadFeatureMap.ts` — `loadFeatureMap`, `markdownFiles`, `parseDoc`,
  `splitFrontmatter`, `parseYaml`, `headings`, `Problem`: the loader to mirror and the helpers to
  export and reuse
- `src/features/loadFeatureMap.spec.ts` — temp-repo test pattern

## Changes

- `src/config/configSchema.ts`: add `DEFAULT_ADR_DIR`, `DEFAULT_INDEX_FILE`, `adrDir` and
  `indexFile` with short why-comments, like `featuresDir`.
- `src/features/loadFeatureMap.ts`: export the frontmatter, YAML and heading helpers the ADR
  loader needs (no behaviour change). If a shared module reads better
  (e.g. `src/features/markdown.ts`), move them there.
- New `src/adr/adrSchema.ts`:
  - `ADR_ID_PATTERN`, `ADR_STATUSES`;
  - `AdrFrontmatterSchema` (strict zod v4; an empty or null `superseded_by` normalises to
    `null`) and its type;
  - `ADR_SECTIONS` (the four sections, in order).
- New `src/adr/loadAdrs.ts`: `loadAdrs(repoRoot, config): AdrSet | null`.
  - It returns `null` when `adrDir` doesn't exist.
  - `AdrSet` = `{ adrs: AdrDoc[]; problems: Problem[] }`.
  - `AdrDoc` = `{ path, idFromPath, frontmatter: AdrFrontmatter | null, sections: string[] }`,
    sorted by id.
  - Per-file problems as errors, each with a clear message:
    - no frontmatter, invalid YAML, invalid frontmatter;
    - id ≠ file name, a file name that is not a valid id;
    - a missing section, sections out of order.
  - A file in a subfolder → warning `not an ADR: ADRs live at <adrDir>/<id>.md`. `README.md` is
    skipped silently.
  - Paths repo-relative, `/`-separated. The loader never throws on content.
- `src/adr/loadAdrs.spec.ts` with a temp repo.

## Done when

- Tests assert:
  - `null` without the folder;
  - a valid ADR loads with every field, including an unquoted `date` and an empty
    `superseded_by` → `null`;
  - one error each for: missing frontmatter, unknown frontmatter key, invalid status,
    2 or 9 keywords, id ≠ file name, missing `## Decision`, sections out of order;
  - the subfolder warning;
  - `README.md` is ignored.
- The config defaults test covers both new keys.
- The existing `src/features/*.spec.ts` and `src/config/*.spec.ts` cases pass unchanged.
