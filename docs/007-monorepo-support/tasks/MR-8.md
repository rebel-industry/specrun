# MR-8 — Init: section menu, re-run and choice prompt

Phase 1 · Needs: MR-1 · Implements: MRD-17, MRD-18, MRD-22 (frame)

`specrun init` becomes re-runnable. On an existing config it opens a section menu and changes
only what the user picks. The first run still walks everything. This task builds the frame: the
`choose` prompt, the two modes, the menu, the Workspace and Limits sections, and writing
everything once on Done. The Verify, Docs and Projects sections are later tasks. Until then the
menu shows them with today's behaviour (Verify: the current `askCheck`) or leaves them out (Docs,
Projects).

## Decisions

- **MRD-17** — **First run** (no `specrun.config.json`): one walkthrough in this order: specs
  folder → workspace (worktree, copied files, setup) →
  `Is this a monorepo with several apps? [y/N]` (yes → the Projects section, MRD-21) → verify
  steps (MRD-19) → docs (MRD-20) → limits → `Run the check now?` (today's loop). **Re-run**
  (config exists, terminal): the section menu below (Workspace incl. specs folder, Verify steps,
  Limits, Docs, Projects, Done), each line with a summary of the current values, default `Done`;
  the menu repeats until Done. Nothing (config or files) is written before Done; Ctrl+C writes
  nothing. `--yes` / `--force` behave as today.
- **MRD-18** — `Prompter` gets `choose(question, options, fallback)`: options are
  `{ key, label }`, printed one per line as `  <key>) <label>`. The prompt is
  `<question> [<fallback>]: `; Enter takes the fallback, an unknown key asks again. Keys are
  numbers for lists and letters for actions (verify editor). The scripted test prompter
  supports it.
- **MRD-22 (frame)** — On Done init writes the merged config (unknown keys kept). Then it applies
  the planned file changes and regenerates the indexes. One line is printed per change:
  `Updated specrun.config.json`, `✔ created <path>`, `✔ deleted <path>`, then the next hints.
  (This task provides the plan of file changes as an empty list that MR-10 fills.)

```
$ specrun init
specrun.config.json exists — pick what to change.
  1) Workspace     worktree, setup, copied files
  2) Verify steps  4 steps, 1 final
  3) Limits        15 % / 5 %
  4) Docs          feature map on · glossary off
  5) Projects      bro, simulator, engine
  6) Done — write and exit
Choice [6]:
```

## Read first

- `src/cli/prompter.ts` — `Prompter`, `createPrompter` (add `choose`).
- `test/fakes/fakePrompter.ts` — `createScriptedPrompter`; extend for `choose`.
- `src/cli/prompter.spec.ts` — pattern for prompt parsing tests.
- `src/cli/configWizard.ts` — `askConfig` (the linear flow to split), `WizardAnswers`,
  `ExistingSchema`, `defaultAnswers`, `mergeConfig`.
- `src/cli/commands/init.ts` — `setupConfig`: where the mode is chosen and the file written.
- `src/cli/commands/init.spec.ts` — `initInteractive` harness; existing scripted answer lists.

## Changes

- `prompter.ts` + fake: `choose`.
- Split the wizard: `configWizard.ts` grows past a readable size, so move the interactive flow
  into a folder `src/cli/wizard/`. Use one module per section (`workspace.ts`, `limits.ts` here)
  plus `menu.ts` (first-run walk and re-run menu). `configWizard.ts` keeps detection, defaults
  and merging.
- `WizardAnswers` carries every key a section edits: today's keys plus `verifyFinal`,
  `projects`, `featuresDir`, `glossary` (prefilled from the existing file via `ExistingSchema`;
  keys not present stay absent on write) and a list of planned file changes (empty for now).
  `mergeConfig` writes them back; unknown keys keep surviving.
- `setupConfig`: interactive + existing file → menu; interactive + no file → first-run walk;
  write and apply only after Done; print the MRD-22 lines.
- Menu summaries per the mockup. The Docs and Projects lines appear once their sections exist;
  until then leave them out.

## Done when

- `prompter.spec.ts`: `choose` takes the fallback on Enter, re-asks on an unknown key.
- `init.spec.ts`: a re-run opens the menu, edits only the picked section (Limits) and keeps all
  other keys byte-equal. Ctrl+C (scripted cancel) in the menu leaves the file untouched. The
  first run follows the MRD-17 order (sections not built yet are skipped).
- Existing `--yes` / `--force` tests pass unchanged. Interactive tests whose scripted answers
  change because of the new flow are updated (expected change); their assertions on the
  written config stay the same.
- `npm run check` green.
