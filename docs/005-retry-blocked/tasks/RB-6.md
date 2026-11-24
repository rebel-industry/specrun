# RB-6 — CLI: set refuses to drop parked work, status shows block and next action

Phase 1 · Needs: RB-1 · Implements: RBD-10, RBD-11, RBD-14 (help texts)

Prevents the request's incident: `specrun set … todo` can no longer silently drop parked work.
`specrun status <spec>` tells why a task is blocked and what the next run will do with it.

## Decisions

- **RBD-10** — `specrun set <spec> <task> todo | done` refuses a task with parked work
  (`parkedRef` set) unless `--discard-work` is given (SpecrunError `parked-work`).
  `--discard-work` keeps the git ref, and the state stops treating it as parked. `set … blocked`
  is always allowed.
- **RBD-11** — `specrun status <spec>`:
  - STATUS shows `blocked (<source>)`;
  - a new PARKED column shows `parked` or nothing;
  - a new NEXT column shows `re-verify`, `resume`, `--retry-blocked` (for `wait-retry`) or
    nothing;
  - `--json` adds `block`, `parkedRef` and `next` (the next-action value) per task;
  - the overview of all specs is unchanged.
- **RBD-14** (this part) — the help of `run --retry-blocked` and `set` say: a blocked task is
  recovered by `specrun run` (verify) or `specrun run --retry-blocked` (others), and
  `set … todo --discard-work` starts over.
- Texts (verbatim):

```
specrun status v1
ID    TITLE   SIZE  MODEL    STATUS            PARKED  NEXT             TURNS  COST
SR-3  …       M     default  blocked (verify)  parked  re-verify        41     $2.10
SR-7  …       S     default  blocked (agent)   parked  --retry-blocked  12     $0.40
SR-8  …       M     default  todo

specrun set v1 SR-5 todo --reason "retry"
Error: SR-5 has parked work (blocked: verify)
  - to retry it, just run: specrun run v1
  - to start over without it: specrun set v1 SR-5 todo --reason … --discard-work
```

## Read first

- `src/cli/commands/set.ts` — whole file. It doesn't derive state yet: load events with
  `readEvents` like `status.ts` does
- `src/cli/commands/status.ts` — the per-spec table (from the `tasks` map near the end) and
  `--json`
- `src/cli/commands/set.spec.ts`, `status.spec.ts` — patterns and the assertions on the exact
  table header and JSON shape
- `src/cli/commands/run.ts` — the `--retry-blocked` option (line ~226)
- `src/errors.ts` — the `SpecrunErrorCode` union (add `parked-work`)
- the next-action function and state fields from RB-1 (`src/events/taskState.ts`)

## Changes

- `set.ts`: a `--discard-work` option. Derive the state before appending, and refuse `todo` /
  `done` with parked work using the texts above. With the flag, append as today.
- `status.ts`: the STATUS label, the PARKED and NEXT columns, and the JSON fields. NEXT maps
  `start` and null to nothing, `resume` → `resume`, `re-verify` → `re-verify`, `wait-retry` →
  `--retry-blocked`, `retry` → nothing.
- `run.ts`: `--retry-blocked` help:
  `retry tasks blocked by the agent, max-turns, protocol or errors (verify-blocked tasks re-verify on every run)`.
  `set` description: append `; a blocked task is retried by "specrun run", use --discard-work to start over`.
- `errors.ts`: the `parked-work` code.

## Done when

- `set.spec.ts`:
  - refusal with exit / error code `parked-work` and both hint lines for `todo` and `done` on a
    task with parked work;
  - success with `--discard-work`;
  - `blocked` always allowed;
  - no refusal when nothing is parked.
- `status.spec.ts`:
  - table with the new columns for a verify-blocked parked task, an agent-blocked task and a
    todo task;
  - JSON carries `block`, `parkedRef`, `next`.
  - The exact-header and JSON-shape assertions are updated (expected change).
- The overview test (no spec argument) passes unchanged.
- `npm run check` is green.
