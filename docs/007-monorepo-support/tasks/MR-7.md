# MR-7 — Projects in the task prompt and plan context

Phase 1 · Needs: MR-2 · Implements: MRD-11, MRD-12

In project mode a task session is told which projects it works in and where their indexes and
maps are, so it reads the right index before Claude Code loads the nested `CLAUDE.md`. A planning
session gets the list of projects with their maps. Single-map mode prompts stay byte-identical.

## Decisions

- **MRD-11** — In project mode the spec part of the prompt (after `TASK_PROMPT.md`) gets a
  section `## Projects of this task`. It has one line per project of the task (all projects when
  `null`): `- <name> (<root>) — index <indexFile> · feature map <featuresDir>` with the name in backticks,
  with `no index` / `no feature map` when the file or folder doesn't exist. It is counted in the
  existing `spec` prompt part; the event schema doesn't change. Single-map mode adds nothing.
- **MRD-12** — In project mode `renderPlanContext` replaces the `Feature map:` line with
  `- Projects:` followed by one line per project:
  `- <name> (<root>) — <summary> · feature map <featuresDir>/README.md` with the name in backticks, or
  `no feature map`. (The plan skill text is MR-12.)

## Read first

- `src/session/buildPrompt.ts` — `buildPrompt`, `BuildPromptInput`, `PromptParts` (lines
  19–79). It has no config or repo root today; add what the section needs to the input.
- `src/session/buildPrompt.spec.ts` — pattern; existing cases must stay unchanged.
- The `buildPrompt` caller in `src/runner/runSpec.ts` (`grep -n buildPrompt`) — pass the extra
  input.
- `src/plan/planContext.ts` — `PlanContextInput.featureMap`, `renderPlanContext`.
- `src/cli/commands/plan.ts` — builds the context (around line 83).
- `src/plan/planContext.spec.ts` — pattern.
- `src/spec/specProjects.ts` (from MR-2) and `src/config/projects.ts` (from MR-1).

## Changes

- `buildPrompt.ts`: the MRD-11 section, appended to the spec part (also when the spec has no
  `TASK_PROMPT.md`), and existence checks injected or done through the given repo root of the
  worktree. Paths are repo-relative.
- `planContext.ts`: input carries either the single feature map or the project list
  (a discriminated union, not two optional fields); render per MRD-12.
- `plan.ts`: build the input from the resolved projects.

## Done when

- `buildPrompt.spec.ts`: project-mode section for a scoped task, for `null` (all projects), with
  `no index` / `no feature map`; `parts.spec` includes it; single-map prompt unchanged.
- `planContext.spec.ts`: project list with and without map and summary; single-map text
  unchanged.
- `npm run check` green.
