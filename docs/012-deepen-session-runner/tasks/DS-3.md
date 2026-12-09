# DS-3 — The session driver

Phase 2 · Needs: DS-2 · Implements: DSD-1 – DSD-6, DSD-17 (driver spec)

Build the session driver: the one loop that drives an agent session segment by segment for a
task, an improve session or a merge session, holding the account pool. Its sources are today's
`runSpec.runSessions`, `improveRun.runSegments` and `resolveMerge`. The callers move onto it in
DS-4 (task), DS-5 (improve) and DS-6 (merge); this task adds the module, the merge follow-ups
and the driver spec only.

## Decisions

- **DSD-1** — `src/session/sessionDriver.ts` + `sessionDriver.spec.ts`.
  `createSessionDriver(deps: SessionDriverDeps): SessionDriver` with `SessionDriverDeps = {
repoRoot; accounts: readonly [RunAccount, ...RunAccount[]]; burn: boolean; clock; usageStore;
reporter; stop; signal; sessions: { task: AgentSession; improve: AgentSession } }` and
  `SessionDriver = { drive<T>(input: DriveInput<T>): Promise<DriveResult<T>> }`. It creates the
  account pool once; `src/runner/accountPool.ts` is imported only by the driver (and its own
  spec); the `RunAccount` type stays exported there. No module but the driver calls
  `AgentSession.run`. Plain objects, explicit return types.
- **DSD-2** — `DriveInput<T> = { scope: DriveScope; cwd; model; config: () => Config; prompt: ()
=> { text: string; parts: PromptParts }; compactAt: number | null; entry: SessionEntry; log:
(event: NewEvent) => SpecrunEvent; verifyCommands: readonly string[]; settle: (call, session:
{ sessionId: string | null }) => Promise<Settle<T>> }`. `DriveScope = { kind: 'task'; spec:
string; task: string; briefPath: string } | { kind: 'improve'; owner: string; phase: <the
improve RunPhase> } | { kind: 'merge'; conflicts: readonly string[] }`. `config` is read per
  segment. `prompt` is called only on a fresh start and, when `compactAt` is set, for the
  compaction's task prompt (CTD-6). `log` is where the drive's events go (and the pool's while
  this drive runs). `call` is the scope's closing call: the `complete_task` payload for task and
  merge, the `report_improvements` improvements for improve. `Settle<T> = { kind: 'done'; value:
T } | { kind: 'continue'; reason: SessionReason; prompt: string } | { kind: 'fail'; why: string
}`; `continue` resumes the same session.
- **DSD-3** — **task**: `sessions.task`; follow-ups `limitResumePrompt`, `errorRetryPrompt`,
  `noCallNudgePrompt`; a stop ends only waits; HEAD moved → soft reset to the HEAD before the
  segment + `protocol.violation` (`kind: 'agent-commit'`, detail as today); transcript
  `<transcriptsDir>/<basename(repoRoot)>/<spec>/<task>/<id>-<segment>.jsonl.gz`; phase
  `{ kind: 'agent', task }`, activity/turn updates with the task id. **improve**:
  `sessions.improve`; follow-ups `improveLimitResumePrompt`, `improveErrorRetryPrompt`,
  `improveReminderPrompt`; a stop or abort aborts the running segment and is checked before each
  segment; HEAD moved → soft reset + warn `improve session moved HEAD <a> → <b>; soft-reset`;
  transcript `<…>/<owner>/improve/<id>-<segment>.jsonl.gz`; phase = the scope's phase, updates
  with `IMPROVE_ACTIVITY`. **merge**: `sessions.task`; new follow-ups `mergeLimitResumePrompt`,
  `mergeErrorRetryPrompt`, `mergeReminderPrompt` in `followUps.ts`; stop/abort as improve; HEAD
  is never checked or reset; transcript `<…>/all/merge/<id>-<segment>.jsonl.gz`; phase
  `{ kind: 'merge', conflicts }`, updates with `MERGE_ACTIVITY = '(merge)'`. **Fresh start**: task
  keeps RBD-5 — only `block-retry` keeps its follow-up after the prompt (joined with
  `PART_SEPARATOR`), any other reason is logged `start` with the prompt alone, segment 0, no
  previous totals; improve and merge send the prompt, plus `\n<follow-up>\n` when there is one,
  logged with the follow-up's reason or `start`.
- **DSD-4** — `who` = the task id, `improve` or `merge`. `limit` → pool limit hit, then resume
  with the limit follow-up (`limit-resume`). `no-call` → one reminder (`nudge`), then `failed`:
  task `{ source: 'protocol', reason: 'ended without calling complete_task or block_task, also
after a reminder' }`, improve `ended without calling report_improvements, also after a
reminder`, merge `ended without calling complete_task, also after a reminder`. `blocked` → task
  `{ source: 'agent', reason, kind }` from `block_task` else `{ source: 'error', reason: 'blocked
without a block_task call' }`; improve `the session ended blocked`; merge the `block_task`
  reason. `max-turns` → `{ source: 'max-turns', reason: 'reached maxTurns (<n>)' }`. `error` →
  transient and retries left: wait `TRANSIENT_WAITS_MS[min(n, len-1)]` (`limit.wait` reason
  `error-retry`), warn `<who> session error (<shortened to 80>), retry <n>/<max> in <s> s`,
  resume with the error follow-up (`error-retry`); only consecutive errors count (RBD-24); else
  `{ source: 'error', reason: error }`. `completed` without the closing tool → `{ source:
'error', reason: 'completed without a <tool> call' }`. `interrupted` → task: `interrupted`;
  improve/merge: `interrupted` on abort, `stopped` on a stop request, else failed `the session
was interrupted`. `settle` → `done` ends `settled`, `continue` resumes (`segment + 1`), `fail`
  ends `failed { source: 'error', reason: why }`.
- **DSD-5** — `DriveResult<T> = ({ kind: 'settled'; value: T } | { kind: 'failed'; cause: {
source: 'agent' | 'max-turns' | 'protocol' | 'error'; reason: string; kind?: string } } | {
kind: 'weekly' } | { kind: 'stopped' } | { kind: 'interrupted' }) & { totals: { sessionId;
segments; account; turns; peakContext; inputTokens; outputTokens; cacheRead; cacheWrite;
costUsd; durationMs } }`. `drive` never rejects on a session outcome, wait, stop or abort (an
  abort during a wait → `interrupted`); it rejects only on I/O or programmer faults (git, `log`,
  `settle` throwing). Listeners on `signal` / `stop` are removed when it returns or rejects.
- **DSD-6** — Per segment: (improve/merge: stop/abort check) → pause check (a drive starts with
  no current account, then sticky — MAD-9) → switch (`account.switched` only for task scope) →
  `session.started` → `session.identified` (RBD-18) → `run` → `session.finished` → analytics
  (every scope with a session id; the brief only for task scope; failure → warn `analytics for
<who> failed: <message>`) → usage snapshot → HEAD policy → outcome. `session.*` events carry
  the scope and `account`; `session.started` has `attempt` (entry's; 1 for improve/merge) and
  `prompt` parts (zeros unless a fresh task start). `limit.wait` carries `task` only for task
  scope. Reporter `turn` updates add the task's totals before the drive as today.

## Read first

- `src/runner/runSpec.ts` — `runSessions`, `checkHead`, `toolDetail`, `errorMessage`, `shorten`,
  `isAbort`, `NO_PARTS` (the task protocol to move)
- `src/runner/improveRun.ts` — `runSegments`, `undoCommit` (the improve protocol, stop/abort)
- `src/runner/resolveMerge.ts` — the merge session call and its failure reasons
- `src/runner/accountPool.ts` + `accountPool.spec.ts` — the pool the driver wraps
- `src/session/agentSession.ts`, `src/session/followUps.ts`, `src/session/improvePrompt.ts`
  (the improve follow-ups), `src/session/transientError.ts`
- `src/runner/reporter.ts` — `RunPhase`, `IMPROVE_ACTIVITY`
- `test/fakes/fakeSession.ts`, `test/fakes/fakeClock.ts`; `src/runner/runSpec.spec.ts` lines
  89–140 (harness) and the cases at 503–608, 655–728, 829–1091 — the behaviour the driver spec
  must cover
- `SessionEntry` / fresh entry from DS-2 in `src/events/taskState.ts`

## Changes

- New `src/session/sessionDriver.ts` per DSD-1 – DSD-6; one copy of `errorMessage`, `shorten`,
  `isAbort`, `toolDetail` lives here (`toolDetail` moves from `runSpec.ts`; runSpec and
  improveRun import it from here until DS-4 / DS-5 delete their loops).
- `src/runner/reporter.ts`: `RunPhase` gains `{ kind: 'merge'; conflicts: string[] }`; export
  `MERGE_ACTIVITY = '(merge)'`. `eventLines.ts` / `dashboardStore.ts` only need to compile (a
  `merge` case returning a minimal line/label); DS-6 finishes them.
- `src/session/followUps.ts`: `mergeLimitResumePrompt`, `mergeErrorRetryPrompt(error)`,
  `mergeReminderPrompt` — merge wording of the task texts (resolve the conflicts, end with
  complete_task or block_task, don't stage or commit).
- New `src/session/sessionDriver.spec.ts`: fake session, fake clock, a temp git repo for the
  HEAD cases (docs/testing.md).

## Done when

- `sessionDriver.spec.ts` covers: limit hit → wait → resume of the same session (segment + 1,
  `limit-resume`); weekly-low before a segment and after a limit hit → `weekly`; transient retry,
  the refill after a healthy segment (RBD-24), retries used up → `failed` error, non-transient at
  once; reminder then fail for each scope; agent commit undone with `protocol.violation` (task)
  and warn (improve); merge HEAD untouched; compaction gets the lazy prompt on a resumed segment;
  `continue` resumes the same session; the fresh-start rules (RBD-5 for task, appended follow-up
  for improve); stop during a wait (all scopes) and during a segment (improve aborts, task runs
  on); abort → `interrupted` without rejecting; account priority, fallback, burn and
  `account.switched` (from runSpec.spec's several-accounts block); analytics failure only warns;
  `totals` sum the segments.
- `npm run check` is green; existing tests unchanged.
