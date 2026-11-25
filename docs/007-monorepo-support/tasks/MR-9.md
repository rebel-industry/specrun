# MR-9 — Init: verify step editor

Phase 1 · Needs: MR-8 · Implements: MRD-19

Verify steps become editable in `specrun init` as a list: add, edit, remove, move, per-task or
final, with projects in project mode. It replaces today's "keep all steps or replace them with
one command" question, in the first-run walk and in the re-run menu's Verify section.

## Decisions

- **MRD-19** — Lists `verify` (heading `Verify steps (per task)`) and `verifyFinal`
  (`Final steps`) numbered across both, each line `<n>) <name>  <command>  [<projects>]`
  (projects only in project mode). The actions are `a) Add  e) Edit  r) Remove  m) Move  b) Back`
  (default `b`). Add and Edit ask `Step name`, `Command`,
  `Projects (comma-separated, - for none)` (project mode only; names validated, asks again on an
  unknown one) and `Run after each task or only at the end? (task/final) [task]`; Edit prefills.
  Remove confirms `Remove step "<name>"? [y/N]`. Move asks `New position` within the step's
  list. At least one per-task step must remain; Back with none asks to add one. Replaces today's
  keep-all-or-one-command question (`askCheck`).
- **MRD-17 (part)** — The first run ends with `Run the check now?` (today's loop). It runs the
  per-task steps as today.
- **MRD-18** — use `choose` for the action prompt (letters as keys).

```
Verify steps (per task)
  1) typecheck  cd tools/bro && pnpm verify:typecheck   [bro]
  2) features   specrun check
  3) engine-test cd game/combat-engine && dotnet test … [engine]
Final steps
  4) test-all   cd tools/bro && pnpm verify:test:all    [bro]
  a) Add  e) Edit  r) Remove  m) Move  b) Back
Choice [b]:
```

## Read first

- `src/cli/configWizard.ts` — `askCheck`, the check loop at the end of `askConfig` (or where
  MR-8 moved them; see its notes).
- `src/cli/wizard/` (from MR-8) — section module pattern and `WizardAnswers`.
- `src/config/configSchema.ts` — `VerifyStepSchema` with `projects` (MR-1).
- `src/config/projects.ts` (from MR-1) — `isProjectMode`, project names.
- `src/cli/commands/init.spec.ts` — `initInteractive` harness.

## Changes

- New section module for the verify editor in `src/cli/wizard/`, used by both the first-run
  walk and the menu. Export the single-step questions (name, command, projects, task/final) as
  their own function: MR-11 reuses them for per-project steps with the project prefilled.
- On first run the editor starts from the detected check (`defaultAnswers`), as today's
  question did.
- Remove `askCheck` and its callers. The "Change the check command?" branch of the check loop
  now opens the editor.
- The menu's Verify summary: `<n> steps, <m> final`.

## Done when

- `init.spec.ts` (or a section spec): add, edit, remove (with confirm), move, switch a step
  between per-task and final, and projects in project mode (unknown name re-asked). Removing the
  last per-task step makes Back ask for one. A re-run that edits one step keeps the others
  byte-equal.
- First run with detected scripts still writes the same single `check` step when the user only
  presses Enter (existing case; its scripted answers may change, its config assertion not).
- `npm run check` green.
