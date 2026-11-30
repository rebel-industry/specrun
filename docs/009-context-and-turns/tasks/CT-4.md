# CT-4 — write-spec rules for XL tasks and deleted files

Phase 1 · Needs: — · Implements: CTD-7

An XL task deleted files a feature doc named. Its brief didn't mention the doc, so verify failed and
the fix ran on a 340k context. Whole-file reads also stay in the context for the rest of the session.
Teach the write-spec skill to prevent both.

## Decisions

- **CTD-7** — XL briefs give line ranges or symbols in Read first for every file over 300 lines. Any
  brief that deletes or moves files lists the feature docs naming them under Changes (`grep` in the
  features folder). Both kinds have "`specrun check` is green" in Done when.

## Read first

- `plugin/skills/write-spec/SKILL.md` — § 3 (the XL bullet) and § 5 (Read first, Changes, Done when)

## Changes

- `plugin/skills/write-spec/SKILL.md` § 5: one sub-bullet each under **Read first**, **Changes** and
  **Done when** with the rules of CTD-7. The feature doc rule applies only in repos with a feature
  map.
- § 3: the XL bullet refers to the Read first rule in one clause.

## Done when

- Every rule of CTD-7 is in the skill exactly once; no other rule changed.
- `npm run check` is green.
