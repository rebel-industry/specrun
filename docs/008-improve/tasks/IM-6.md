# IM-6 — Init: After a run section

Phase 1 · Needs: IM-1 · Implements: IMD-7, IMD-9 · Features: `setup/config`

The chime and improve settings become editable in `specrun init`, in the first-run walk and as a menu section.

## Decisions

- **IMD-7** (Config) — `improveEvery`: positive integer or `null` (never offer), default `10`. `improveAfterRun`: boolean, default `false`.
- **IMD-9** (Init section) — New menu section `After a run` (key 6, Done moves to 7); the first run asks it after limits. Questions and texts as in UI/UX. The silent window is asked only with the sound on. Invalid answers ask again. `chimeOnFinish`, `chimeSilentBetween`, `improveAfterRun`, `improveEvery` are written only when they differ from the default or the key is already in the file.

Agreed UI/UX of this part:

```
  5) Projects      none
  6) After a run   chime off, improve after run off, offer every 10 specs
  7) Done — write and exit
Choice [7]:

Play a sound when a run ends [y/N]
No sound between (HH:MM-HH:MM, - for never silent) [00:00-08:00]:
Run improve after every complete run [y/N]
Offer improve every … merged specs (- for never) [10]:
```

## Read first

- `src/cli/wizard/limits.ts` — pattern for the section module (questions + summary)
- `src/cli/wizard/menu.ts` — `walkFirstRun`, `runMenu`, `DONE`
- `src/cli/configWizard.ts` — `WizardAnswers`, `ExistingSchema` (lenient), `defaultAnswers`, `mergeConfig`
- `src/config/configSchema.ts` — `chimeOnFinish`, `chimeSilentBetween` (`null` = never silent), `ClockTimeSchema`
- `src/cli/commands/init.spec.ts` — `initInteractive`, first-run answer lists and the `6` / `[6]` answers

## Changes

- `src/cli/wizard/afterRun.ts`: `askAfterRun(prompter, answers)` and `afterRunSummary(answers)` — `chime on|off, improve after run on|off, offer every <n> specs` or `no improve offer`.
- `-` as window writes `null`; `-` as interval writes `null`. Window input is `HH:MM-HH:MM`; validate with the schema, not a second regex (export what is needed).
- `configWizard.ts`: the four keys in answers, lenient existing schema, defaults and `mergeConfig` (IMD-9's write rule). `--yes` writes none of them into a new config.
- `menu.ts`: key 6, Done 7, first run after limits and before the check.

## Done when

- `init.spec.ts`: section edits all four; sound off skips the window; invalid window and interval ask again; `-` for both; defaults write no key; an existing key is kept and updated; `--yes` output unchanged.
- Expected changes: first-run answer lists get the new answers; every menu answer `6` for Done becomes `7`, and the `Choice [6]` assertion becomes `[7]`.
