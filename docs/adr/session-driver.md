---
id: session-driver
title: Every unattended agent session runs through the session driver
status: accepted
date: 2026-12-09
keywords:
  [
    session driver,
    agent session,
    segment,
    usage limits,
    accounts,
    transient retry,
    improve session,
    merge session,
  ]
specs: [012-deepen-session-runner, 013-deepen-verified-merge]
superseded_by:
---

# Every unattended agent session runs through the session driver

## Context

The loop that drives an agent session segment by segment — account choice, pause check, limit
waits, transient retries with backoff, one reminder, undoing an agent commit, transcript paths,
session events — was written twice (`runSpec.runSessions`, `improveRun.runSegments`) and skipped
entirely by the merge-conflict session of `run --all`. The copies drifted (RB-11's retry reset,
improve's missing session events), and the account pool's five methods carried a call order every
caller re-implemented.

## Options considered

- **One driver, scope-driven, with a `settle` callback** — the scope decides the protocol
  (follow-up prompts, stop policy, HEAD policy, closing call); the caller's only logic is
  `settle(closingCall) → done | continue | fail`. Chosen: deepest interface, every piece has a
  caller.
- **A continue handle returned to the caller** — keeps verify visible in the runner, but hands the
  loop's ordering back to every caller.
- **A `SessionKind` strategy object** — open to future kinds without driver changes, but a wide
  interface and policy spread over callers, for kinds that don't exist yet.
- **Full ports & adapters with in-memory git and run log** — driver tests without git, but adapters
  only tests use; real temp repos are the project's practice (docs/testing.md).

## Decision

No module calls `AgentSession.run` directly except the session driver. One driver exists per run
(or command) and holds the account pool, so a run, its merges and the improve session after it
share usage knowledge. A caller passes a scope, cwd, model, a lazy prompt, a resume entry derived
from the run log and a `settle` callback; `drive` never rejects on a session outcome and returns
how the session ended with its totals. A merge session never soft-resets HEAD (it would lose the
merge in progress; the verified merge decides HEAD after it); task and improve sessions undo an agent commit (SRD-6).

## Consequences

- Limit, retry, reminder and account fixes land once; merge sessions get waits and retries.
- A new session kind means a new scope in the driver (and in `session-event-scope`), not a new
  loop.
- The account pool becomes internal to the driver; its callers go away.
