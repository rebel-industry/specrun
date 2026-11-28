# Explore

How to walk a codebase for deepening opportunities. It works for an interactive and an
unattended session alike: it asks nothing, writes no report and hands nothing off. The result is
the list of friction points and deepening candidates you found, in your final reply.

Use the vocabulary of the **codebase-design** skill (**module**, **interface**, **depth**,
**seam**, **adapter**, **leverage**, **locality**) exactly, and the domain terms of the
**glossary** skill.

## Scope before you scan: YAGNI

Deepening a module pays off by making future changes to it easier, so weight the parts of the
codebase that change. Decide _where_ to look before you look:

- A named direction (a module, a subsystem, a pain point) is taken as given; skip the inference
  below.
- A **focus hint** (specs and a git range) says where to look first. It neither replaces the
  hot-spot search nor limits it: start with the files the range touched, then keep looking.
- Otherwise find the hot spots yourself.

Finding hot spots: walk back a good stretch of `git log --oneline --stat` for the files and
areas that keep coming up. specrun's run data sharpens this when the repo has finished runs:
`specrun stats --json` (tasks with many `verifyRounds` or a high `fix` share) and
`specrun deviations --json` (`test-trap` and `spec-bug` deviations) point at code that is hard
to change or to test. Map them to files through the task briefs. Scattered changes with no hot
spot → widen the net.

In project mode (`projects` in `specrun.config.json`), scope to the projects the direction, the
focus hint or the hot spots fall in.

## Read first, for the area you're touching

- the feature map (`featuresDir`, **feature-map** skill): the README, then the docs whose
  `code:` covers the area — they name what the code does for the user;
- the index and the matching ADRs (grep the index for the area's keywords);
- the project's `CLAUDE.md` and test docs: the fakes and stand-ins they name decide the
  dependency category of a candidate (codebase-design `DEEPENING.md`).

## Walk the code

Don't follow rigid heuristics; explore organically and note where you experience friction:

- Where does understanding one concept require bouncing between many small modules?
- Where are modules **shallow**, with an interface nearly as complex as the implementation?
- Where have pure functions been extracted just for testability, but the real bugs hide in how
  they're called (no **locality**)?
- Where do tightly-coupled modules leak across their seams?
- Which parts are untested, or hard to test through their current interface?

Apply the **deletion test** to anything you suspect is shallow: would deleting it concentrate
complexity, or just move it? "Yes, concentrates" is the signal you want.

## ADRs and glossary

- Decisions already made live in the ADRs; an `accepted` ADR binds and is not re-litigated. Note
  a candidate that contradicts one only when the friction is real enough to supersede it, and
  say which ADR and why.
- Never re-propose what a `rejected` ADR rejected unless something changed — then say what.
  Don't list every refactor an ADR forbids.
- Name things with glossary terms for the domain and codebase-design terms for the architecture.
  A concept the glossary lacks is noted, not added.
