---
name: adr
description: The ADR standard — architecture decision records for decisions that reach beyond one spec, kept in the repo's adrDir and found through a generated index. Use when a decision affects architecture, formats or conventions across specs, before proposing or deciding something that may already be decided, and when writing, accepting or superseding an ADR — e.g. "write an ADR", "record this decision", "is there an ADR for this", "supersede the ADR", "zapiš rozhodnutí", "napiš ADR", "existuje k tomu rozhodnutí".
---

# ADR

An **ADR** records one decision that outlives the spec that made it. Specs are frozen after they
close; the current state lives in the feature map and the ADRs; follow-up work is a new spec.

## Location

`adrDir` in `specrun.config.json` (default `specrun/adr`): one file `<adrDir>/<id>.md` per ADR.
Without the directory nothing here applies. The generated index (`indexFile`, written by
`specrun index`, imported in `CLAUDE.md`) lists every ADR with status and keywords. Never edit
the index by hand; `specrun check` reports a stale one.

## When an ADR is warranted

- **ADR:** a decision reaching beyond one spec — architecture, data and file formats,
  conventions, a library or protocol choice others must follow.
- **Not an ADR:** a small decision that only matters inside the spec. It stays in the spec's
  decision log.

When unsure, ask whether a later spec could unknowingly contradict it. Yes → ADR.

## Read before you propose

Before proposing a decision, read the index and grep it for your keywords, then read the matching
ADRs.

- An `accepted` ADR binds you. A decision contradicting it needs a superseding ADR, never a
  silent deviation.
- **Never re-propose a rejected ADR.** Rejected ADRs stay on purpose; if circumstances changed,
  say what changed and propose a new ADR that references the old one in its Context.

## Format

Copy `templates/adr.md`. Frontmatter:

- `id` — kebab-case slug, equal to the file name; no numbers.
- `title` — the decision as a sentence ("Events are stored as append-only JSONL"), not a topic.
- `status` — `proposed | accepted | rejected | superseded`.
- `date` — `YYYY-MM-DD` of the proposal.
- `keywords` — 3–8, chosen to be grepped: the words a later reader would search for. Prefer
  domain terms (glossary) and the names of the things the decision touches.
- `specs` — spec folder names. Always include the current spec.
- `projects` — optional, names of configured `projects` the decision applies to; omit it for a
  global ADR (untagged = global). Only in project mode.
- `superseded_by` — empty until superseded, then the id of the new ADR.

Sections, in this order: `## Context`, `## Options considered`, `## Decision`, `## Consequences`.
Keep it short: one page, the rejected options with the reason they lost.

## Lifecycle

`proposed` → `accepted` or `rejected`; `accepted` → `superseded`.

- **Agents create only `proposed`.** A human accepts or rejects (the review session applies the
  verdict). Never set `accepted` yourself.
- **Superseding:** write the new ADR as `proposed`. When it is accepted, the old one gets
  `status: superseded` and `superseded_by: <new id>`. Nothing else in the old ADR changes.
- After adding or changing an ADR, run `specrun index` and `specrun check`.
- Feature docs touched by the decision list the ADR id under `adrs:` (feature-map skill).

## Reporting

An unattended task that proposes an ADR names its id in the `complete_task` notes. In a planning
session, the final message lists the proposed ADRs.
