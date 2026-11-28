Spec **Improve** (`docs/008-improve/`), task **{TASK}**. Decision IDs `IMD-n` refer to the decision
log in `docs/008-improve/README.md` — open it only for a decision the brief cites but doesn't
quote.

## Rules of this spec

- **Without improve nothing changes.** A run without `--improve`, a log without improve events and
  a config without the new keys behave exactly as before; existing tests stay green unchanged,
  except for the expected changes the brief names.
- New fields in `history.json`, events and `--json` output are additive and defaulted; no version
  number changes (IMD-19, IMD-20).
- Use the terms **improve session** and **improvement** (IMD-24); a deviation is never called an
  improvement.
- Don't add the new keys to this repo's `specrun.config.json`: the specrun running this spec may
  not know them.
- Read `docs/testing.md` before writing the first test.
