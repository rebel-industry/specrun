---
id: insights/review
title: Deviation review
status: draft
depends_on:
  - insights/run-log
  - insights/stats
code:
  - src/review/
  - src/cli/commands/review.ts
  - src/cli/reviewCommit.ts
  - src/cli/claudeCodeSession.ts
tests:
  - src/review/buildReview.spec.ts
  - src/review/reviewContext.spec.ts
  - src/cli/commands/review.spec.ts
  - src/cli/claudeCodeSession.spec.ts
specs:
  - 004-multi-account
  - 006-epics
  - 008-improve
  - 011-deepen-spec-workspace
  - 013-deepen-verified-merge
keywords:
  - review
  - deviations
  - verdict
  - overturn
  - proposed ADR
  - specrun review
  - improvement
---

# Deviation review

## Purpose

Lets a user settle the deviations agents reported together with Claude Code, with everything
needed already gathered, so decisions are quick and end up in the right place.

## Capabilities

- A user can start a review of one or more specs' deviations, optionally of one kind, in Claude Code on the same terminal.
- The session starts with gathered context: config, spec location, relevant decision rows, task rules, and per task the deviations, commit and brief.
- A user can pick the Claude account a review session runs on.
- A user can see the context and instructions without starting a session.
- The review of a spec of an all-specs run checks merged state against `specrun/all`.
- Each deviation is judged as confirm, overturn, rule fix or noise, and the user decides what is recorded or changed.
- The review opens with an overview of every deviation and its proposed verdict, then asks until each one is decided.
- Every option of a question shows a preview of what it changes, what it costs and what it rules out.
- Lessons tied to one feature go into that feature's doc when the repo has a feature map.
- A user can settle proposed ADRs of a spec in the same session: accept, reject, or supersede, each with its own question.
- Reviewed deviations are marked and left out of later reviews unless asked for.
- A user can settle the improvements of an improve session in the same review and the same series of questions: fix task, new spec or skip; an improvement that explains a deviation is merged with it.
- After a review on its own, a user is offered to commit what it changed, marks included.
- The review starts with improvements alone too, and lists unreviewed ones of every named spec, archived included.

## Expectations

- A spec with proposed ADRs is reviewed even when it has no deviations.
- Nothing is changed without the user's OK.
- No deviation is settled without the user: the clear cases get one question of their own.
- An answer is final; a later question never undoes a decision made earlier.
- Without a feature map the review behaves as it does with one, minus the feature-doc step.
- Improvements are left out when a kind is given; reviewed ones only reappear with the include-reviewed option.
- Marking asks once for deviations and improvements together; a part with none is left out.

## Pitfalls

- An ADR too large for the context budget is listed by path only; the session reads it itself.
- Already reviewed deviations only reappear with the include-reviewed option.
