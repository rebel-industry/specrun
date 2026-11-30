Spec **Context and turns** (`docs/009-context-and-turns/`), task **{TASK}**. Decision IDs `CTD-n`
refer to the decision log in `docs/009-context-and-turns/README.md` — open it only for a decision
the brief cites but doesn't quote.

## Rules of this spec

- Costs and tokens are cumulative across a resumed session; turns are not (CTD-1). Never change
  how costs and tokens are computed.
- A task whose size has no `compactAt` runs exactly as before.
- Recorded `events.jsonl` and `history.json` files are never rewritten (CTD-3).
- Don't change this repo's `specrun.config.json`: the specrun running this spec may not know the
  new key.
- Read `docs/testing.md` before writing the first test.
- If `verify:format` fails only on `docs/009-context-and-turns/PROGRESS.md`, the running
  specrun wrote it with its older renderer: regenerate it with this branch's `renderProgress` (a
  throwaway script, deleted afterwards) — never edit it by hand.
