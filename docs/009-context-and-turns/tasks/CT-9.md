# CT-9 — Keep copied text in PROGRESS.md and the index Prettier-stable

Phase 3 · Needs: — · Implements: CTD-17

Features: insights/run-log, knowledge/index

The generated `PROGRESS.md` failed the `format` verify step three times in this spec, and agents
reformatted it by hand. Cause: `renderProgress` copies agent-written text (deviations, questions)
verbatim, and Prettier rewrites some inline Markdown — a deviation with `*above*` becomes
`_above_`. Every repo that runs Prettier hits this as soon as an agent writes emphasis. Rule in
`CLAUDE.md` (Conventions): every document renderer emits text Prettier leaves unchanged.

## Decisions

- **CTD-17** — free text a renderer copies into a generated document is normalized to what Prettier
  writes for it, outside code spans: `*x*` → `_x_`, `__x__` → `**x**`, plus whatever else the test
  below turns up. Text inside backtick code spans is never touched. The meaning of the text stays
  the same; no escaping that shows up in the rendered Markdown.

## Read first

- `src/progress/renderProgress.ts` — `inline` and `table` (115–128), the deviation and question
  lines (30–60)
- `src/progress/renderProgress.spec.ts` — the Prettier test (around 166)
- `src/index/renderIndex.ts` — where summaries and keywords from feature docs and ADRs are copied
- `src/index/renderIndex.spec.ts`
- `.prettierrc` — the style the tests format with

## Changes

- New `src/markdown/inlineText.ts` + spec: `prettierInline(text: string): string` — joins lines
  (today's `inline`) and normalizes emphasis outside code spans. Add `markdown/` to the layout in
  `CLAUDE.md`.
- `renderProgress` and `renderIndex` (all exported renderers in it) use it for every copied free
  text; `renderProgress`'s private `inline` goes away.

## Done when

- `inlineText.spec.ts`: emphasis with `*` and strong with `__` normalized; intraword `*` (`a*b*c`)
  and `snake_case` unchanged; code spans with `*x*` unchanged; multi-line text joined.
- `renderProgress.spec.ts` and `renderIndex.spec.ts`: a document rendered from tricky texts (the
  cases above, a `|` in a table cell, a deviation with `*above*`) equals
  `await format(markdown, { parser: 'markdown', singleQuote: true, printWidth: 100 })`.
- Existing renderer outputs without such texts are unchanged.
- `npm run check` is green; `npx prettier --check docs/009-context-and-turns/PROGRESS.md` passes
  after the run regenerates it (don't format it by hand).
