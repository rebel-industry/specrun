# IX-8 — Review settles proposed ADRs

Phase 2 · Needs: IX-1 · Implements: IXD-6, IXD-13

`specrun review` brings the proposed ADRs of the reviewed specs into the same Claude Code
session as the deviations. The user accepts, edits or rejects each ADR there.

## Decisions

- **IXD-6** — An ADR belongs to spec X when its `specs:` lists X. No git history is consulted.
- **IXD-13** —
  - A review starts when there are deviations **or** proposed ADRs. With nothing at all it prints
    `No deviations or proposed ADRs — nothing to review.`
  - Start line: `Reviewing <n> deviation(s) and <m> proposed ADR(s) with Claude — context in …`
    (a part with 0 items is left out).
  - The context lists each proposed ADR: path, title, content.
  - The prompt has Claude judge each ADR as accept, edit (then accept) or reject:
    - the status is edited in the ADR file;
    - accepting a superseding ADR also marks the old one;
    - a rejection may add a fix task by the existing fix-task rules.
  - ADRs are read from where the spec's files live (worktree, or the main checkout).
- **IXD-5** — "Superseding: the new ADR is proposed; when it is accepted, the old one gets
  `status: superseded` and `superseded_by: <new id>`. Rejected ADRs stay."
- Reviewed ADRs need no "reviewed" mark: their status change is the record.

## Read first

- `src/cli/commands/review.ts` — `runReview`: the early return on no entries, the start line,
  `--print`
- `src/review/reviewContext.ts` — `ReviewContext`, `ReviewSpecContext`, `ReviewLocation`,
  `gatherReviewContext`
- `src/review/buildReview.ts` — `renderContext`, `buildReview`: the first message text
- `src/review/reviewPrompt.md` — instructions: overview (§3), question order (§4), apply (§5)
- `src/adr/loadAdrs.ts` (IX-1)
- `src/review/reviewContext.spec.ts`, `src/cli/commands/review.spec.ts` — test patterns

## Changes

- `reviewContext.ts`:
  - `ReviewSpecContext` gains `proposedAdrs: { path, title, content }[]`, read from the spec's
    location: the worktree when it exists, else the repo root; for archived specs, the repo root.
  - Specs selected by name, or with no names every active spec plus the archived specs in
    history, must be gathered even when they have no deviations but do have proposed ADRs.
  - Large ADR content counts against the brief budget the same way briefs do: over budget → path
    only.
- `buildReview.ts`:
  - render a `Proposed ADRs` block per spec;
  - the first message mentions the ADRs when there are any.
- `reviewPrompt.md`:
  - each proposed ADR is a finding in the overview (verdict accept / edit / reject) and gets its
    own question;
  - §5: apply by editing `status` (and the content on edit), and handle superseding as in IXD-5;
  - a reject that undoes built work adds a fix task.
- `review.ts`:
  - the start condition, the nothing-to-review text and the start line as in IXD-13;
  - "mark as reviewed" still concerns only deviations (skip that question with 0 deviations).

## Done when

- Tests assert:
  - a spec with only proposed ADRs starts a review;
  - the nothing text;
  - the start line with both counts and with each count 0;
  - the context contains the ADR block from the worktree when one exists;
  - accepted or other-spec ADRs are not listed.
- The existing `review.spec.ts`, `reviewContext.spec.ts` and `buildReview.spec.ts` cases pass.
  The only expected text change is the old nothing-to-review line.
