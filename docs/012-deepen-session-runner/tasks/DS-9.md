# DS-9 — Update the feature map

Phase 3 · Needs: all · Implements: DSD-18

Bring the living docs in line with what this spec built, so the next planning session finds
current docs. Standard: the **feature-map** skill. There is no glossary in this repo.

## Decisions

- **DSD-18** — ADRs `session-driver` and `session-event-scope` list `012-deepen-session-runner`
  under `specs:` (done while planning; the user accepts them). `docs/json-output.md` describes
  `merge` and the new source of `improve`. Feature docs: `code:` / `tests:` gain
  `src/session/sessionDriver.ts`, `src/runner/taskWork.ts` and their specs; `adrs:` gain both
  ADRs where touched. No glossary in this repo.
- Update the docs from the tasks' notes and deviations in the prompt plus `git log --stat`
  (read-only git only; never run git commands that change state).
- Feature map: add `012-deepen-session-runner` to `specs:` of every touched feature doc:
  `run/orchestration`, `run/limits`, `run/accounts`, `run/verify-commit`, `run/dashboard`,
  `insights/improve`, `insights/run-log`, `insights/stats`, `specs/format`. No new feature. Obey
  the feature-map skill's detail rule. Only a human sets `verified`; keep the status you found.
  Don't change the ADRs' `status`.
- User-visible changes worth a line (only where the doc's level of detail covers them): improve
  and merge sessions log session lines, waits and retries like tasks (`insights/improve`,
  `insights/run-log`, `run/limits`); the merge session of `run --all` waits out limits and a
  stop / weekly limit during it ends the run like during a spec (`run/orchestration`,
  `run/limits`); the dashboard shows the merge session (`run/dashboard`); `specrun stats` shows
  merge sessions on their own line (`insights/stats`); session events carry a scope
  (`insights/run-log`, keyword list may drop or keep `improve.finished`).

## Read first

- `docs/features/README.md` — index and diagram (no new node expected)
- `docs/features/run/orchestration.md`, `run/limits.md`, `run/accounts.md`,
  `run/verify-commit.md`, `run/dashboard.md`, `insights/improve.md`, `insights/run-log.md`,
  `insights/stats.md`, `specs/format.md`
- `docs/adr/session-driver.md`, `docs/adr/session-event-scope.md` — ids and keywords
- `plugin/skills/feature-map/SKILL.md` — format, detail rule, update steps

## Changes

- The touched feature docs: `specs:`, `adrs:`, and `code:` / `tests:` entries for files this
  spec added or removed (`src/runner/accountPool.ts` stays, now internal to the driver).
  `## Pitfalls` lines from deviations, if any.
- `specrun index` if a keyword changed.

## Done when

- `specrun check` is green.
- Every touched feature lists `012-deepen-session-runner` under `specs:`.
- `grep -rln "sessionDriver" docs/features` lists at least `run/orchestration.md`;
  `grep -rln "taskWork" docs/features` lists at least `run/verify-commit.md`.
