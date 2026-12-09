# VM-3 — The Claude Code session launcher

Phase 1 · Needs: — · Implements: VMD-10

`plan`, `review`, `improve` and the close conflict resolver each check for a terminal, pick an
account, launch `claude` and throw the same claude-missing error, and each has its own
`launch` / `accounts` override. One launcher module does it, reached through one seam in
`CliDeps`.

## Decisions

- **VMD-10** — `src/cli/claudeCodeSession.ts` + spec. `CliDeps.claudeCode: { launch: InteractiveRunner; accounts?: SessionAccountSeams }` (`defaultCliDeps`: `{ launch: runInteractive }`; `captureDeps` in `test/fixtures/specRepo.ts`: a launch that throws `captureDeps launches no claude`). `openClaudeCode(request: { repoRoot; config; command: string; printHint: string; account: string | undefined }, deps: CliDeps): Promise<ClaudeCodeSession>`: `!deps.interactive` → `SpecrunError('terminal-required', '<command> needs a terminal', ['run it in a terminal, or <printHint>'])`; then `accountForSession(repoRoot, config, account, deps, deps.claudeCode.accounts)` (MAD-15: before the caller writes anything). `ClaudeCodeSession = { start(args: readonly string[], options: { cwd: string; fallback: string }): Promise<{ code: number }> }`: launches `claude` with `env: account.env ?? deps.env`; a start error → `SpecrunError('claude-missing', 'Could not start claude', [error, 'install Claude Code (https://claude.com/claude-code), or <fallback>'])`. plan: `printHint` `use --print for the text`, fallback `use --print`; review: `use --print (or specrun deviations) for the text`, `use --print`; improve: `use --print for the message`, `use --print`. The `launch` / `accounts` overrides of plan, review, improve, close, unshelve, archive and offerImprove go. `accountForSession` is called only by the launcher.
- **VMD-13 (launcher)** — `claudeCodeSession.spec.ts` covers the terminal check, account choice and token env, start args / cwd and claude-missing. plan, review and improve keep one launch smoke case each; their terminal-required / claude-missing / account cases move.
- Q4: the fake lives in `CliDeps.claudeCode`.
- The terminal-required and claude-missing texts of plan, review and improve stay exactly as they are.

## Read first

- `src/cli/commands/plan.ts` — `runPlan` from the `print` check to the `launch` call; `PlanOverrides`
- `src/cli/commands/review.ts` — `runReview` (terminal check → account → file → launch); `ReviewOverrides`
- `src/cli/commands/improve.ts` — `runImprove`; `ImproveOverrides`
- `src/cli/conflictSession.ts` — `conflictResolver` (moves onto the launcher here; VM-4 turns it into the Resolver adapter)
- `src/cli/accountsFor.ts` — `accountForSession`, `SessionAccountSeams`
- `src/cli/cliDeps.ts` and `test/fixtures/specRepo.ts` (`captureDeps`)
- `src/cli/commands/close.ts`, `unshelve.ts`, `archive.ts`, `src/cli/offerImprove.ts` — where `launch` is passed through
- `src/cli/commands/review.spec.ts` / `improve.spec.ts` — the terminal-required, claude-missing and account cases to move

## Changes

- New `src/cli/claudeCodeSession.ts` + `claudeCodeSession.spec.ts` (VMD-10).
- `CliDeps` gains `claudeCode`; `defaultCliDeps` and `captureDeps` set it. Other test files that build a `CliDeps` literal by hand follow (an expected change).
- plan, review and improve use `openClaudeCode` then `start`. plan keeps its order: open (terminal check + account) before it writes the folder, context file and removes the commit message file, then start.
- `conflictSession.ts` uses the launcher (no account name; fallback `merge by hand (git merge <branch>) and run <again> again`; the headline becomes `Could not start claude`).
- Remove the `launch` / `accounts` overrides and their pass-through in close, unshelve, archive and offerImprove. Tests set `deps.claudeCode` instead (an expected change in plan, review, improve, close, unshelve, archive and offerImprove specs).

## Done when

- `claudeCodeSession.spec.ts`: no terminal → `terminal-required` with the hint; named account and priority choice set the child env from the injected token resolver; `start` passes args, cwd and env; a start error → `claude-missing` with the fallback.
- plan, review and improve each keep one smoke case asserting the launch (args, cwd); their other cases (what happens around the session) stay, using `deps.claudeCode`.
- `grep -rn "runInteractive\|accountForSession" src --exclude=*.spec.ts` finds only `src/process/run.ts`, `src/cli/cliDeps.ts`, `src/cli/accountsFor.ts` and `src/cli/claudeCodeSession.ts`.
- `npm run check` is green.
