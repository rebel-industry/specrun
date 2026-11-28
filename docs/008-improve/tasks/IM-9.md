# IM-9 — Improve session: tool, protocol and prompt

Phase 2 · Needs: IM-1, IM-2 · Implements: IMD-13, IMD-14, IMD-15 · Features: `run/orchestration`

Everything the unattended session needs except running it: the `report_improvements` tool, an SDK session with other tools, and the prompt built from the shipped skill files and the run's context.

## Decisions

- **IMD-13** (Unattended session) — One Agent SDK session (model: `--model`, else `models.strong`; `maxTurns` from the config; cwd = the run's workspace) explores the code, never asks and ends with the MCP tool `report_improvements`. Built-in tools: `Read` and `Bash` only. Its prompt = improve protocol + `EXPLORE.md` + the codebase-design vocabulary (both read from the shipped `plugin/` folder, as a plain prompt: SDK sessions load no plugins) + the context of IMD-14. A session that ends without the call gets one reminder in the same session.
- **IMD-14** (What it knows) — Per spec of the run: name, title, README path, each done task with id, title, commit and changed files, and every deviation (reviewed ones too) with its id (`deviationId`), kind, what, why and question. The agent starts at the code these specs changed (a hint, not a limit), takes the deviations into account as evidence of friction, and names in each finding the deviations it explains. Decisions in the spec's README and accepted or rejected ADRs are not re-litigated.
- **IMD-15** (Improvement) — Finding shape (zod): `title`, `files: string[]` (≥ 1), `features: string[]`, `problem`, `solution`, `benefit`, `sketch: { before, after }` (ASCII), `strength: 'strong' | 'worth-exploring' | 'speculative'`, `size` (`SIZE_NAMES`), `deviations: string[]` (deviation ids). The tool input adds `spec` (one of the run's specs; unknown → the last). No HTML report, no cap on the number; strongest first. Id: first 12 hex of sha256 over `[title, files, problem]`.

## Read first

- `src/session/specrunTools.ts` + spec — pattern for the MCP tool: schema, handler that re-validates, `RECORDED_REPLY`, `ToolCall`
- `src/session/sdkSession.ts` — `SESSION_TOOLS`, `SdkSessionDeps.createTools`, `classify` (maps any other tool to `blocked`); `sdkSession.spec.ts` + `test/fakes/fakeQuery.ts`
- `src/session/buildPrompt.ts` — `PART_SEPARATOR`, `PROTOCOL_PATH`; `src/session/protocol.md` — tone; `scripts/copy-assets.mjs`
- `src/session/followUps.ts` — `noCallNudgePrompt`
- `plugin/skills/improve-codebase-architecture/EXPLORE.md` (IM-2), `plugin/skills/codebase-design/SKILL.md`
- `src/runner/runSpec.ts` lines 930, 966 and `src/runner/resolveMerge.ts` line 68 — users of `ToolCall`

## Changes

- `ToolCall` gains the `report_improvements` variant (findings, each with its `spec`). `classify`: it counts as `completed`.
- `src/session/improveTools.ts`: server with this one tool. `[]` is a valid report.
- `sdkSession.ts`: the built-in tools become a dep (default `SESSION_TOOLS`); `createTools` accepts any factory of the same shape. An exported factory for the improve session (`Read`, `Bash`, improve tools).
- `src/session/improveProtocol.md` (+ `copy-assets.mjs`): unattended, read-only (no edits, no git state changes, no servers), no questions, sharp problem / solution / benefit, ASCII before/after sketch, sizes as in specrun, strongest first, finish with `report_improvements` (also with an empty list).
- `src/session/improvePrompt.ts`: pure `buildImprovePrompt(context, parts)`, a loader for the shipped files (plugin folder relative to the module, valid from `src/` and `dist/`; frontmatter stripped), and a reminder prompt. Context type holds exactly IMD-14.

## Done when

- Specs: tool accepts a valid report and an empty one, rejects an unknown strength or empty `files` with a message; session passes only `Read`, `Bash` and the MCP tool; a report classifies as `completed`.
- Prompt: contains every deviation id, task commit and file, both skill files without frontmatter, and the hint wording "a hint, not a limit"; without deviations it says there are none. The loader finds the real plugin files.
- `specrunTools.spec.ts`, `sdkSession.spec.ts` and the runner specs pass unchanged.
