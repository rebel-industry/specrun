---
name: improve-codebase-architecture
description: Scan a codebase for deepening opportunities, present them as a visual HTML report, grill through the one the user picks and hand the outcome to a spec. Started by the user as /specrun:improve-codebase-architecture — e.g. "review the architecture", "find deepening opportunities", "zhodnoť architekturu", "najdi mělké moduly".
disable-model-invocation: true
---

# Improve Codebase Architecture

Surface architectural friction and propose **deepening opportunities**: refactors that turn
shallow modules into deep ones. The aim is testability and AI-navigability. The outcome is a
decided candidate that becomes a spec — this session never edits code.

The session is built on two vocabularies; follow their skills, don't restate their rules:

- **codebase-design** skill — the architecture vocabulary (**module**, **interface**,
  **depth**, **seam**, **adapter**, **leverage**, **locality**) and its principles (the deletion
  test, "the interface is the test surface", "one adapter = hypothetical seam, two = real"). Use
  these terms exactly; don't drift into "component", "service", "API" or "boundary".
- **glossary** skill — the domain language in the `glossary` file of `specrun.config.json`
  (default `specrun/GLOSSARY.md`, usually already in context through `CLAUDE.md`). It gives
  names to good seams.

Decisions already made live in the ADRs (`adrDir`, listed in the generated index `indexFile`;
**adr** skill) and are not re-litigated.

## 1. Explore

**Scope before you scan: YAGNI.** Deepening a module pays off by making future changes to it
easier, so weight the parts of the codebase that change. Decide _where_ to look before you look:

- If the user named a direction (a module, a subsystem, a pain point), take it and skip the
  inference below.
- Otherwise find the hot spots: walk back a good stretch of `git log --oneline --stat` for the
  files and areas that keep coming up. specrun's run data sharpens this when the repo has
  finished runs: `specrun stats --json` (tasks with many `verifyRounds` or a high `fix` share)
  and `specrun deviations --json` (`test-trap` and `spec-bug` deviations) point at code that is
  hard to change or to test. Map them to files through the task briefs. Scattered changes with
  no hot spot → widen the net.
- In project mode (`projects` in `specrun.config.json`), scope to the projects the direction or
  the hot spots fall in.

Read first, for the area you're touching:

- the feature map (`featuresDir`, **feature-map** skill): the README, then the docs whose
  `code:` covers the area — they name what the code does for the user;
- the index and the matching ADRs (grep the index for the area's keywords);
- the project's `CLAUDE.md` and test docs: the fakes and stand-ins they name decide the
  dependency category of a candidate (codebase-design `DEEPENING.md`).

Then spawn a sub-agent with a fresh context window to walk the code. Give it the scope, the
codebase-design vocabulary and the glossary terms. Don't follow rigid heuristics; explore
organically and note where you experience friction:

- Where does understanding one concept require bouncing between many small modules?
- Where are modules **shallow**, with an interface nearly as complex as the implementation?
- Where have pure functions been extracted just for testability, but the real bugs hide in how
  they're called (no **locality**)?
- Where do tightly-coupled modules leak across their seams?
- Which parts are untested, or hard to test through their current interface?

Apply the **deletion test** to anything you suspect is shallow: would deleting it concentrate
complexity, or just move it? "Yes, concentrates" is the signal you want.

## 2. Present candidates as an HTML report

Write one self-contained HTML file outside the repo: `<tmpdir>/architecture-review-<timestamp>.html`,
`<tmpdir>` from `$TMPDIR`, falling back to `/tmp`. Open it for the user (`open <path>` on macOS,
`xdg-open <path>` on Linux) and give them the absolute path.

The report uses Tailwind and Mermaid from CDNs; each candidate gets a **before/after
visualisation**. Be visual. For each candidate, a card with:

- **Files**: the files/modules involved
- **Features**: the feature ids (`<area>/<name>`, qualified `<project>:<area>/<name>` across
  projects) whose behaviour sits in those files
- **Problem**: why the current architecture causes friction
- **Solution**: plain English description of what would change
- **Benefits**: in terms of locality and leverage, and how tests would improve
- **Before / After diagram**: side by side, illustrating the shallowness and the deepening
- **Recommendation strength**: `Strong`, `Worth exploring` or `Speculative`, as a badge

End the report with a **Top recommendation**: which candidate you'd tackle first and why.

**Glossary terms for the domain, codebase-design terms for the architecture.** If the glossary
defines **Spec**, talk about "the Spec loader module", not "the SpecStuffHandler", and not "the
Spec service".

**ADR conflicts:** an `accepted` ADR binds. Surface a candidate that contradicts one only when
the friction is real enough to supersede it, and mark it in the card (_"contradicts
`events-append-only`, worth superseding because…"_). Never re-propose what a `rejected` ADR
rejected unless something changed — then say what. Don't list every refactor an ADR forbids.

See [HTML-REPORT.md](HTML-REPORT.md) for the scaffold, diagram patterns and styling.

Do NOT propose interfaces yet. After the file is written, ask the user which candidates to
explore (`AskUserQuestion`, multi-select, the candidates as options).

## 3. Grill the chosen candidate

Follow the **refine** skill (its question format, §3) to walk the decision tree with the user:
constraints, dependencies and their category, the shape of the deepened module, what sits
behind the seam, which tests survive and which are replaced.

To compare alternative interfaces, use the design-it-twice pattern of the **codebase-design**
skill (`DESIGN-IT-TWICE.md`).

Record what crystallizes, as it crystallizes:

- **Naming a deepened module after a concept the glossary lacks, or sharpening a fuzzy term?**
  The user agreeing to it is what makes it a term — update the glossary file (**glossary**
  skill: English term, the user's Czech words). No glossary file → skip, and mention it in the
  final message.
- **A decision reaching beyond this refactor** (a convention every module of the kind must
  follow, superseding an ADR)? Write a `proposed` ADR (**adr** skill); the user accepts it.
- **User rejects the candidate with a load-bearing reason?** Offer an ADR: _"Want me to record
  this so future architecture reviews don't re-suggest it?"_ Only when a future explorer would
  need the reason; skip ephemeral ones ("not now") and self-evident ones. Written as `proposed`;
  once the user accepts it, it binds the next review.
- After any ADR change, run `specrun index` and `specrun check`.

## 4. Hand off to a spec

The refactor itself runs as a spec, not in this session. When a candidate is decided, write the
request the **plan** skill starts from to `<tmpdir>/architecture-request-<timestamp>.md`: the
problem, the agreed interface and seam, the dependency category and test strategy (replace,
don't layer), the files, the affected feature ids and the ADRs/glossary terms touched. Then
give the user the command `specrun plan -n <name> -f <path>` (`<name>`: kebab-case, no number,
e.g. `deepen-spec-loader`) — or, if they ask, continue here with the **write-spec** skill.

## Final message

The report path, the decided candidate (or none), the glossary terms and ADRs changed, and the
`specrun plan` command with the request file.
