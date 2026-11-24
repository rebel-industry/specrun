# RB-5 — Retry transient session errors within the run

Phase 1 · Needs: RB-1, RB-4 · Implements: RBD-13

A session that fails with an overloaded or network error no longer blocks the task at once. The
runner waits and continues the same session a configured number of times, then blocks with
`error` as today.

## Decisions

- **RBD-13** — a session with outcome `error` whose text is transient is retried within the run.
  - Config `transientRetries` (int ≥ 0, default 2). The waits are 60 s, then 300 s (the last
    value repeats).
  - The wait goes through the existing limit wait (`limit.wait` reason `error-retry`, dashboard
    `waiting … (error-retry)`).
  - The retry continues the session with reason `error-retry` and a prompt naming the error, or
    starts fresh without a session id.
  - Transient = the text matches `overloaded`, `api_error`, HTTP 500/502/503/504/529,
    `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`, `socket hang up`, `fetch failed` or
    `The session ended without a result.` Rate-limit texts are not matched, because limits have
    their own handling (`limit`).
  - Counted per task per run. When the retries are used up, the task blocks with `error` as
    today.
- Walkthrough texts: log `<id> session error (<short error>), retry <n>/<max> in <60 s>`,
  dashboard `⏳ waiting until 10:42 (error-retry) · 0:58 left`.
- RB-1 already added `error-retry` to the session reasons, the `limit.wait` reasons and
  `WaitingUpdate`.

## Read first

- `src/session/sdkSession.ts` — `classify` (lines 114–138), where error texts come from and the
  `LIMIT_TEXT` regex pattern
- `src/runner/runSpec.ts` — `case 'error'` in `runTask`, and `wait` (~304–330), the limit wait to
  reuse with the new reason
- `src/config/configSchema.ts` — `maxTurns` / `verifyFixRounds` (lines 88–89), the pattern for
  the new key
- `src/session/followUps.ts` — `limitResumePrompt`, the pattern for `errorRetryPrompt`
- `src/runner/runSpec.spec.ts` — "waits for the reset after a limit hit and resumes the same
  session" (~358), the pattern for the new cases
- `src/ui/Dashboard.tsx` — lines 54–60. Check that the waiting line shows the new reason
  without changes.

## Changes

- New `src/session/transientError.ts`: `isTransientError(text: string): boolean` and
  `TRANSIENT_WAITS_MS` (`[60_000, 300_000]`). Test it in `transientError.spec.ts`.
- `configSchema.ts`: `transientRetries: z.number().int().nonnegative().default(2)`. Add it to the
  config docs or the init template if they list every key (check
  `docs/features/setup/config.md` and `src/cli/commands/init.ts`).
- `runSpec.ts`: in `case 'error'`, when the error is transient and retries are left, wait (stop
  or abort ends the wait like a limit wait) and continue with session reason `error-retry` and the prompt from `errorRetryPrompt(error)`.
  Otherwise block as today.
- `followUps.ts`: `errorRetryPrompt(error)`, which says the session failed with a transient error
  (quoted, shortened), the tree is as left, continue, and end with a tool.

## Done when

- `transientError.spec.ts` asserts matches for each listed pattern and non-matches for a
  rate-limit text, a plain `TypeError` and an empty string.
- `runSpec.spec.ts`:
  - overloaded error then success → `limit.wait` `error-retry`, an `error-retry` session
    resuming the same id, commit;
  - errors past `transientRetries` → blocked with source `error`;
  - a non-transient error → blocked at once (the existing behaviour);
  - stop request during the wait → run ends `stopped`.
- Any test that enumerates the config keys or the config schema defaults is updated (expected
  change).
- `npm run check` is green.
