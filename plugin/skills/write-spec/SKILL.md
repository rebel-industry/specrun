---
name: write-spec
description: Write an implementation spec that specrun runs unattended — <specsDir>/<spec>/ with tasks.yaml (tasks with phase, needs, model and size), README.md (request, analysis, decision log, task overview), a spec-specific TASK_PROMPT.md and one self-contained brief per task in tasks/. Use when the user asks to write something up as a spec, plan or task list for implementation — e.g. "write this up as a spec", "turn this into a spec for specrun", "new spec in docs", "sepiš to jako spec", "zapiš to do docs".
---

# Write spec

Produce a spec that unattended agents implement **task by task with no questions**.
`specrun run <spec>` runs each task in a fresh Agent SDK session (CLAUDE.md is loaded
automatically) whose prompt is:

1. specrun's built-in protocol — how to work unattended, no git commands, ambiguity and spec
   bugs, finishing with `complete_task` (summary, commit message, notes, deviations) or
   `block_task`. Never repeat it in a spec.
2. the spec's `TASK_PROMPT.md` with `{TASK}` replaced — only rules specific to this spec,
3. the task brief `tasks/<TASK>.md`,
4. the notes and deviations every task it needs reported through `complete_task`.

A task runs only when everything it needs is done. The runner verifies (the `verify` steps of
`specrun.config.json`) and commits on green, so briefs never tell the agent to commit or to
update progress files. The agent reads **no other spec file** unless the brief points it there,
so the brief is where all context for the task goes. Every token in the prompt, and every file
the agent reads, is paid again on each later turn — short, precise briefs are the main lever on
cost.

Templates: [templates/](templates/) — copy them, never reconstruct the format from memory.

## 1. Make sure the decisions are agreed

The decisions are binding for the implementing agents, so they may contain only decisions the
user agreed to.

- If the conversation already resolved the open points (e.g. via the `refine` skill), use them.
- If design questions are still open, resolve them first with the `refine` skill
  (`AskUserQuestion`). Only trivial conventional defaults may go in without asking — list them
  in the final message so the user can object.
- A decision reaching beyond this spec is also written as a `proposed` ADR in `adrDir` (**adr**
  skill); the spec's decision log refers to it by id.
- Never present your own proposals as agreed. If the user explicitly wants the spec before
  answering, mark such rows "proposed, to confirm" and say so in the final message.

## 2. Reuse the research

The session writing the spec has usually already researched the code (refine's **File map**).
Don't redo it:

- Take the file map from the conversation. Read only what is still unknown for a brief (a
  pattern file nobody opened yet, a line range to cite).
- Check that every path you cite exists with one batched `ls` / `grep -n` call, not by reading
  the files again. For files a task creates, match the existing layout (e.g. a lib keeping all
  sources under `src/lib/`, a folder named `entities/` not `entity/`) instead of guessing.
- When a brief says to extend something (a type map, a function signature, a build target, a use
  case's input), check that it exists in the shape the brief assumes. If it doesn't, the task that
  needs it must create it — or the brief says so explicitly.
- When a UI task saves or reads a field through a use case, check that the use case's input or
  output carries that field. If not, add the field in the use-case task, not in the UI task.
- When a change makes a status that used to be final (blocked, failed, skipped) workable again,
  find every check that decides there is nothing left to do (loop end, "done", counts, "nothing
  runnable") and name it in the brief.
- Note other specs the change supersedes (the brief tells the agent to add one-line notes there).

## 3. Cut the work into sized tasks

Each session pays a fixed cost (system prompt, CLAUDE.md, protocol, plus reading the brief's
files), and then every turn re-reads the whole growing context. Tasks with many new files and
their tests run long and cost several times more — mostly fixing tests late in the session.

Every task gets a **size** `XS`, `S`, `M`, `L` or `XL`. The expected turn range of each size is
in the project's `specrun.config.json` under `sizes` (defaults: XS 5–15, S 10–25, M 20–45,
L 40–70, XL 60–110 turns; `specrun stats --calibrate` tunes them from real runs). Read the
configured ranges before sizing.

- **XS** — a one-spot change in a file or two, nothing new to test (a copy fix, a moved prop, a
  config value); typical for fix tasks from a review.
- **S** — 1–3 changed files in one folder, no new test suite of its own (a small module, wiring,
  docs).
- **M** (the target) — one coherent commit of **3–8 changed files incl. tests**, in one layer.
  A medium feature (~15–25 files) is typically **3–5 tasks**.
- **L** — only when splitting would make two tasks share almost all of their Read-first list
  (e.g. a component with several states and its test suite).
- **XL** — rare: work that must land in one commit and can't be split, such as a mechanical
  rename or migration across many files. Anything bigger is split. Its Read first gives line
  ranges or symbols for large files (§ 5).
- **Merge** tasks that would each be S and share most of their Read-first list (same folder or
  layer) — e.g. two pure-logic modules in one folder, a module and its wiring into the caller,
  a follow-up that only adds translations / docs.
- **Split** when the read sets differ (domain logic vs. persistence vs. UI), when a task would
  exceed ~8 changed files or two components with their own test suites, and always refactors
  from behaviour changes (refactor first, existing tests as the safety net).
- Quick check: if two tasks' Read-first lists overlap by more than half and together stay ≤ 8
  changed files → merge. If one Read-first list needs more than ~10 entries → split.
- Order by dependency; a task never relies on a later one. Phases only for large specs where
  each phase is shippable on its own (the run doesn't stop between phases — they only order the
  work, lowest first).
- Each task leaves the project's verify steps green.
- When several tasks need the same test fixture or fake (e.g. a sample of a new event or
  finding), the earliest task they all depend on creates it in `test/fixtures/` or
  `test/fakes/` and names it in its brief; the later briefs list it under Read first.

**Model:** `strong` for tasks that need the stronger model — core domain rules, security /
permission rules, data model or migration changes, cross-cutting refactors shared by several
callers, tricky state / history / concurrency handling. Everything else is `default`.

**Living docs.** When the repo has a feature map (`<featuresDir>/README.md`; format:
**feature-map** skill) or a glossary (the `glossary` file; format: **glossary** skill), add one
last task "Update the feature map and glossary" (in project mode: the maps of the touched projects) — named after the docs that exist — (`needs: all`,
size S, model default) from `templates/docs-task.md`. Keep the glossary part only when the spec
agreed term changes. No feature map and no term changes → no such task.

In §4 of the README, add one line on how the work was cut when it isn't obvious.

## 4. Name the spec

- Folder `<specsDir>/<NNN>-<kebab-name>/` (`specsDir` from `specrun.config.json`, default
  `specrun/specs`), e.g. `specrun/specs/014-export-dialog/`. `NNN` is one number series across all specs, active
  and archived (`specrun archive` and `specrun shelve` keep the folder name under
  `<specsDir>/archive/`), so the folders sort in the order they were written. Take the highest
  number in use plus one, zero-padded to three digits (folders without a number don't count; no
  output means `001`):
  `ls -1 <specsDir> <specsDir>/archive 2>/dev/null | grep -oE '^[0-9]+' | sort -n | tail -1`.
- When the session context names the spec folder (`specrun plan`), use it as is — don't compute a
  new number or rename it.
- When one request becomes several specs that must run one after another, give them consecutive
  numbers in run order, and say in each later spec's README §1 which spec must be merged first.
- Two prefixes: tasks `<PX>-n` and decisions `<PD>-n` (e.g. `ED-1` / `EDD-1`; task ids must
  match `^[A-Z][A-Z0-9]*-[0-9]+$`). Check they are unused:
  `grep -rnE '\b<PX>-[0-9]+' <specsDir>/` must return nothing.
- The runner works on branch `specrun/<spec>`; set `branch` in `tasks.yaml` only when the
  project needs another name.

## 5. Write the files

Copy `templates/*` into the spec folder (`task.md` once per task as `tasks/<PX>-n.md`) and fill
every `<placeholder>`; delete optional comment blocks you don't use. Don't author `PROGRESS.md`
— specrun generates it from its run events.

**tasks.yaml** — the machine-readable plan: `title`, optional `branch`, and one entry per task
`{ id, title, phase, needs, model: default | strong, size: XS | S | M | L | XL }` in dependency order.
`needs` lists task ids of this spec (`[]` when none, `all` = every other task); no cycles.
`model` may be omitted for `default`; the header comment says why the strong tasks were picked
(see **Model** above). No task status — specrun keeps it in `events.jsonl`.
With a feature map, each task also gets `features: [<area>/<name>]` — the features it touches
(ids as in the map index). Never invent ids; `specrun check` validates them.
In project mode (`projects` in the config) add a top-level `projects: [<name>]` listing the
projects the spec touches, and write `features` as qualified ids `<project>:<area>/<name>`. Give a
task its own `projects: [<name>]` only when it is narrower than its features imply (a task's
projects: its own, else its qualified features' projects, else the spec's, else all).

**README.md** — for the humans and as the source of truth:

- §1 Request: the user's request close to verbatim (in English), mapped to tasks.
- §2 Analysis: facts from the code with paths; "Side effects to keep in mind".
- §3 Decision log: one row per decision, precise enough to implement without guessing (names,
  formats, keys, signatures). Date + "agreed with the product owner". With a user-visible
  change, a `### UI/UX` subsection below the table holds the agreed walkthrough (refine §4) in
  English: entry points, flow, mockups, states, texts. Terms the spec adds, renames or
  redefines get one decision row listing each term with its definition, Czech words and words to
  avoid — the docs task applies exactly that row.
  A decision that fixes an interface (deps, input, result types) is checked against every
  behaviour decision of the module: each input that behaviour needs (a git runner, a value only
  the caller knows) is a field of that interface.
- §4 Tasks: the overview table only (link, Needs, size, model — the same as `tasks.yaml`);
  details live in the briefs.
- §5 Resolved questions (`Q1…`, answer in bold, decision ID). §6 Out of scope.

**tasks/<PX>-n.md** — self-contained; the agent sees nothing else from the spec:

- Write every file of the spec in the glossary's terms (it is in the agent's context through
  `CLAUDE.md`); a brief that names code after a new term quotes the term decision.

- **Decisions:** quote verbatim every decision the task implements, the §5 answers it depends
  on, and the side effects from §2 that concern it. Don't reference IDs without the text. A UI
  task quotes the parts of the §3 UI/UX walkthrough it builds (mockups and texts verbatim).
- **Read first:** the file map for this task — files to change, one pattern per kind of new
  file (module + its test, component, endpoint, schema), types it uses; each with a symbol or
  line range and why. 3–10 entries, paths only, never pasted code (it goes stale when earlier
  tasks change the files). Don't list files a dependency task creates — its notes will name
  them. Read first must not narrow a source that the Decisions require: if a decision says
  "from X and Y", Read first names both.
  - An XL brief gives line ranges or symbols for every file over 300 lines, so whole-file reads
    don't stay in the context for the rest of the session.
- **Changes:** concrete changes with real paths, names of new modules / functions / props,
  translation keys, docs to annotate ("superseded by <PX>-n").
  - A brief that uses an API, component or key created by an earlier task of the same spec names
    it by role ("the delete mutation from <PX>-n"), never by an exact identifier — the earlier
    task may have had to name it differently. A new endpoint name is checked against the
    endpoints already injected into the same API (a duplicate injection is silently ignored).
  - A brief that deletes or moves files lists the feature docs naming them (`grep` in the
    features folder) as docs to update. Only in repos with a feature map.
  - A spike's brief asks what to measure as open questions ("where does compaction start relative
    to the window"), never a presumed answer; later briefs that depend on the spike cite its
    result document instead of restating the expectation.
- **Done when:** tests that must exist and what they assert; behaviour that must stay unchanged
  and the existing tests guarding it.
  - XL briefs and briefs that delete or move files include "`specrun check` is green".
  - A claim about a command's current output in this repo ("prints only warnings X", "no
    warnings") is checked by running the command while writing the spec; pre-existing problems
    are listed in the brief or fixed by a task.
  - A must-find-nothing grep searches for code identifiers only (symbol, key, path names), never
    natural-language words that also occur in content or game text.
  - It matches only what this task removes: run it while writing the spec and check every
    other hit — a symbol's new home, code a later task removes, a helper a decision keeps —
    is excluded by path or pattern.
  - Each required test must be writable with the existing spec harness. If it needs a new render
    path (another role, a mocked hook), name it in Changes. "Existing cases unchanged" refers to
    the cases; the harness (mocks, state) may be extended.
  - Assertions that enumerate exactly what the task extends (a kind or context count, a tool
    list, sidebar links, an exact reference list) are updated, not kept: name them in the
    brief as expected changes.
  - Exact-shape assertions on something the brief changes (a `toEqual` on an object that gains
    a field, a call whose signature changes) are expected changes too: name them in the brief.
    A spec's "existing tests unchanged" rule then reads "unchanged except the expected
    changes" — otherwise agents keep old signatures as compatibility wrappers.
- No "Implementation notes" section — notes reach later tasks through `complete_task`.
- Test know-how (mocks, queries, traps) lives in the project's test docs, which CLAUDE.md or
  `TASK_PROMPT.md` makes the agent read — don't repeat it in briefs. Name only the test to copy
  in Read first.
- Keep a brief under ~120 lines. Longer means the task is too big or the analysis belongs in
  the README.

**TASK_PROMPT.md** — only what is specific to this spec: where its decision log is, its key
invariant, spec-specific prohibitions with their decision IDs, and project rules for agents
that CLAUDE.md doesn't already state (test docs to read, checks to run while iterating). Never
repeat the protocol (git, background jobs, ambiguity, `complete_task`) or project conventions
from CLAUDE.md, and don't add reading lists — they belong in the briefs. Delete the file if
nothing is left.

## 6. Check and commit

1. Format the markdown with the project's formatter (e.g.
   `npx prettier --write <spec dir>/*.md <spec dir>/tasks/*.md <spec dir>/tasks.yaml`) — then
   re-read lines with inline code containing backticks or `${…}`: prettier can glue them to
   neighbouring words. Rephrase so no inline code contains a backtick. Also check numbered
   lists: a continuation line starting with inline code that contains `<…>` can lose its
   indentation.
2. With a feature map: every brief lists the features it touches. With a feature map or agreed
   term changes: the last task is the docs update.
3. Consistency: every task in `tasks.yaml` has a brief and a row in the README overview with the
   same phase, needs, size and model; the brief's header line has the same phase and needs;
   every decision ID a brief cites is quoted in it and exists in §3.
4. `specrun status <spec>` loads without errors — it validates `tasks.yaml`, ids, needs, cycles
   and that every task has its brief — and lists every task as `todo`. Brief lengths should be
   roughly even for tasks of the same size (an outlier brief is a sizing smell).
5. Commit only the spec folder (`git add <spec dir>`): `docs(<scope>): add <name> spec` with
   the attribution trailer from the system prompt — only when the user asked to commit;
   otherwise tell them it's ready to commit.

## 7. Final message

Short, in the user's language: the folder, the task list (ID, one line, size, model), how the
work was cut, which decisions were defaults or still need confirmation, and the run command
`specrun run <spec>`.
