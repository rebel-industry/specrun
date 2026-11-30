# CT-6 — Rerun a red verify step once

Phase 1 · Needs: — · Implements: CTD-8, CTD-9

Features: run/verify-commit, insights/run-log, insights/stats

A verify step that fails runs once more on the same tree before it counts as red, so a test that
times out under load costs no fix round and blocks no task.

## Decisions

- **CTD-8** — a verify step that exits non-zero is run once more, right away, on the same tree.
  Green the second time: the step is ok and the next step runs. Red again: the step is red as today,
  with the summary of the second run. It lives in `runVerify`, so it covers task verifies,
  re-verifies and merge verifies (`close`, `run --all`) and every step incl. `setup` and
  `verifyFinal`. An invalid config result is not rerun. _default_ — always on, exactly one rerun, no
  config key.
- **CTD-9** — `VerifyStepResult` and the steps of `verify.finished` gain optional `rerun: true`, set
  whenever the step ran twice, green or red; `durationMs` is the sum of both runs. Older events
  without it stay valid. The verify log holds both outputs, the second under
  `===== <step> (rerun) =====`. The run log and the close output say `ok on rerun` / `failed twice`
  instead of `ok` / `failed` for such a step. `verifySummary` gains `flaky` per step: the number of
  rounds in which the step was ok on rerun (0 when read from a history without it).

## Read first

- `src/verify/verify.ts` — `VerifyStepResult`, `runVerify` (46–135); `src/verify/verify.spec.ts` —
  `runVerify` cases (19–63)
- `src/events/eventSchema.ts` — `VerifyFinishedSchema` (190–202); `src/events/eventStore.spec.ts`
- `src/cli/eventLines.ts` — `verify-step` (125–134) and `verify.finished` (170–179);
  `src/cli/commands/close.ts` — `verify-step` (60–63)
- `src/stats/aggregate.ts` — `verifySummary` (199–222); `src/stats/jsonOutput.ts` — the verify
  schema (from 65)
- `src/runner/runSpec.spec.ts` — cases with a red verify
- `docs/json-output.md` — `verify` (20–26, 96 ff.); `README.md` — the verify paragraph (180–186)

## Changes

- `verify.ts`: the rerun; `onStep` is called once per step, after its rerun.
- Event schema, event lines, close output, `verifySummary` and the JSON schema as in CTD-9.
- `README.md`: one sentence on the rerun; `docs/json-output.md`: `flaky`.

## Done when

- `verify.spec.ts`: red then green is ok with `rerun: true`, the summed duration, both outputs in the
  log, and the next step runs; red twice stops with the summary of the second run; a green step runs
  once and has no `rerun` key.
- `runSpec.spec.ts`: red then green commits without a fix round; red twice starts one.
- The spec of the event store: a `verify.finished` with and without `rerun` parses. `aggregate.spec.ts`:
  `flaky` counts only steps ok on rerun; a history without it reads as 0.
- Expected changes: fakes that answer a verify command once now answer the rerun too; counts of
  verify commands after a red step; exact `verifySummary` objects; the red line texts.
