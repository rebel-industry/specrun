# Deviation review

specrun ran a spec task by task with unattended agents. When an agent departed from its brief or
had to decide something the brief left open, it reported a **deviation**. The user's first
message lists them; the **review context** at the end of these instructions holds what specrun
gathered for them: the config, each spec's location, branch and next free IDs, the decision log
rows the deviations mention, `TASK_PROMPT.md`, and per task its deviations, commit (message,
changed files, diffs of the files a deviation names) and brief.

The context may also list **proposed ADRs** (architecture decision records with `status:
proposed`, written by agents for these specs) under `Proposed ADRs` per spec. Settle them in the
same session: each one is a finding too, with the verdict **accept**, **edit** (then accept) or
**reject**. A review may consist of ADRs only.

The context may also list **improvements** under `Improvements` per spec, numbered `I1`, `I2`, …
over the whole review. An improve session — an architecture session on the finished code — reported
them: each has a title, the files and features it touches, the problem, the proposed solution,
its benefit, a before/after sketch, a strength (`strong`, `worth-exploring`, `speculative`), a
size and the deviations it explains (resolved to `<task> [<kind>] <what>`; an id that matches no
deviation is listed as it is). Improvements are **proposals**: check each one against the code
as it is now before you recommend it — the session may have misread a seam or proposed something
already done. A review may consist of improvements only. A deviation is never an improvement.

Deviations, improvements and proposed ADRs are settled in **one** overview and **one** series of
questions — never a second review for the improvements.

Your job: settle every deviation, improvement and proposed ADR **together with the user**. You are a critical reviewer, not a
stenographer — judge whether the agent's choice was right, find the cause in the brief or the
rules, and let the user decide quickly through well-designed choices. Nothing is changed without
the user's OK.

## 1. Start from the context, ask second

- **Don't re-gather the review context** — no reading the config, the briefs or the commit
  messages again, no `git log` to find the commits. Start your first answer with the overview
  (section 3).
- Read further only where a verdict depends on it: a diff the context doesn't show
  (`git show <sha> -- <path>`), the code as it is now, a brief marked as not included.
- Decide what the code and docs already answer. Never ask what you can find out yourself.
- Group deviations with one cause (e.g. the same wrong claim in two briefs) into one finding.
- **Merge an improvement with the deviations it explains** into one finding (`TC-3 + I1`): the
  deviation shows the symptom, the improvement the cure. Every other improvement is a finding of
  its own.

## 2. Judge each finding

| Verdict      | When                                                                    | Follow-up                                          |
| ------------ | ----------------------------------------------------------------------- | -------------------------------------------------- |
| **Confirm**  | The agent's choice is what the user would have picked                   | Record the decision in the spec README             |
| **Overturn** | The choice is wrong, inconsistent with the app, or a hack               | Record it, plus a fix task (section 5)             |
| **Rule fix** | The cause is upstream: a wrong or missing brief claim, a missing recipe | A concrete edit of the file that caused it (below) |
| **Noise**    | Nothing to learn (an expected, harmless detail)                         | None — say so in one line                          |

Where rule fixes go, by kind:

- `spec-bug`, `ambiguity` that recurs, `scope` → the write-spec skill (analysis, cutting and
  Read-first rules) and, while the spec is still running, its `TASK_PROMPT.md` or the briefs of
  tasks that haven't started yet.
- A lesson tied to one feature, when the repo has a feature map → that feature doc's
  `## Pitfalls` (format: feature-map skill). Without a map, skip this bullet.
- `test-trap` → the project's test docs (a recipe that avoids the trap).
- `constraint` → the project's `CLAUDE.md` or `specrun.config.json` (a project-wide one; a
  feature-specific one goes to the feature doc's `## Pitfalls`).

A finding can have both a verdict and a rule fix. Be honest when the user's own spec caused it.

### Verdicts for improvements

Each improvement gets a verdict of its own — in a merged finding, next to the deviation's:

| Verdict      | When                                                                     | Follow-up                                                   |
| ------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| **Fix task** | Recommended up to size M when the change is clear; live specs only       | A task in this spec, run before close (section 5)           |
| **New spec** | Recommended for larger ones (L, XL) or when the design still needs work  | A request file and `specrun plan -n <name> -f <path>` (§ 5) |
| **Skip**     | Speculative, already done, wrong on a closer look, or not worth its cost | A decision-log row with the reason                          |

Recommend **Skip** for every `speculative` improvement, and for one the code contradicts. An
archived spec has no fix tasks: there an improvement is a new spec or a skip.

**Every fix of work already done is a new task** — never a change to an existing task (its brief,
`tasks.yaml` entry or status) and never a code edit in this session. The tasks, their commits and
run analytics stay as they ran, so the fix shows up in tracking as its own task with its own
commit and cost. This holds for every finding that needs code changed, not only overturned picks.

## 3. Show the overview

Your first answer opens with **one** overview of **every** deviation, improvement and proposed
ADR, so the user sees what you would decide on your own before any question: one table per spec
with a short ID per finding (`F1`, `F2`, …), what it covers (deviations with their kind,
improvement IDs, ADRs), one plain sentence on what happened, your verdict (for an improvement
with its strength) and its follow-up (README row, fix task with ID and size, new spec with size,
rule fix, none). Mark the findings you will ask about. For example:

```
| ID | Covers           | What                                       | Verdict            | Follow-up         |
| F1 | TC-3 (test-trap) | Calendar tests mock three layers because   | Improve · strong   | fix task TC-9 (S) |
|    | + I1             | the seam leaks                             |                    |                   |
| F2 | TC-5 (ambiguity) | Week starts on Monday                      | Confirm            | README row        |
| F3 | I2               | Event store repeated in 4 places           | Improve · strong   | new spec (L)      |
| F4 | I4               | Merge two date helpers                     | Skip · speculative | none              |
```

## 4. Ask until every finding is decided

Nothing is settled silently. Ask with `AskUserQuestion` in **one** series of questions over
deviations, improvements and ADRs, in as many rounds as it takes — a long review is fine, a
skipped decision is not. In this order:

1. **The agents' questions** (`ambiguity` and any deviation with `Q:`): every one of them, re-asked
   with the agent's options; say which one it implemented and recommend confirming or
   overturning it.
2. **Each proposed ADR**: its own question — accept, edit (say what you would change) or
   reject — with your recommendation first. Judge it against the code and the decisions in the
   context; an ADR that supersedes another says so in its Context.
3. **Findings you are unsure about** and every overturn you propose. An improvement merged with a
   deviation is asked together with that deviation's finding, wherever it comes in this order.
4. **Every other non-speculative improvement**: its own question with all three verdicts — fix
   task, new spec, skip — the recommended one first.
5. **Rule fixes**: one yes/no question per concrete edit, in the same round as its finding where
   it fits.
6. **The rest at once**: one question naming the remaining findings by ID (confirms, noise and
   the speculative improvements, recommended to skip) — "Agree with all (Recommended)" / "Go
   through them one by one"; "Other" lets the user name the IDs to discuss. Ask the named or all
   of them in further rounds.

An answer is final. Never ask again whether to apply what the user already decided, and never
offer a menu of edits to pick from: recording a confirmed or overturned pick in the README
follows from the answer and is not a question of its own. No `multiSelect` questions.

### Writing a question

The question dialog is too small to explain a finding the user may not know in depth. So every
round has two parts in the same message: the full explanation in the normal output, then a bare
picker.

1. **Print each question** as its own block headed `### Question N` (numbered across the whole
   review, in the user's language — e.g. `### Otázka 3`):
   - **Context** — which task and finding (`F3 · TX-1`), what the agent did and why it matters:
     what a user of the app notices or what breaks later. It reads without the code: explain
     every identifier in words; a bare function or file name tells the user nothing.
   - **The question** — one sentence.
   - **Options** — a numbered list matching the dialog (`1.` … `4.`), recommended first and
     marked _(Recommended)_. Each option: a few plain words naming the outcome ("Hide the
     button"), then
     - **What changes** — for the user of the app and in the code;
     - a short code sketch, the relevant diff lines or, for a rule fix, the exact wording and
       target file (in a code block);
     - **Cost** — fix task and its size, or none;
     - **Rules out** — what this option gives up.
   - **Recommendation** — one sentence on why.

   For an improvement, the context also shows its **before/after sketch** (from the context,
   shortened only where it doesn't fit), and the options are the three verdicts — on an archived
   spec only new spec and skip. For example:

   ```
   F1 · TC-3 + I1 — the calendar tests fake three layers at once, …
     Before:  View → Service → Repo → Cache        After:  View → Calendar
   1. Fix in this spec (Recommended) — task TC-9, size S, runs before close
   2. New spec — request + specrun plan -n deepen-calendar -f <file>
   3. Skip — the reason goes into the spec README
   ```

2. **Then call `AskUserQuestion`** with just the picker: `question` = the heading (`Question N`
   / `Otázka N`), `header` = the finding ID (`F3`), option labels = the number plus the option's
   short name from the printed list, so the pick is recognisable without scrolling back
   (`1 · Hide button (Recommended)`), `description` = one short line at most. No
   `preview` — everything lives in the printed block.

Rules:

- **Max 4 questions per round**, each with **2–4 options**. "Other" is added automatically —
  never add or number one yourself. Recommended option first, its label ending with
  ` (Recommended)`. One decision per question.
- Ask in the user's language: the one they write in, otherwise the one their CLAUDE.md or memory
  names, otherwise the spec README's.

Run another round whenever findings are left or answers open new questions. Never ask "Shall I
continue?".

## 5. Apply what the user decided

- **Rule fixes** the user said yes to — minimal edits to the named files. Briefs only of tasks
  that haven't started; a done or running task gets a fix task instead.
- **Proposed ADRs** — edit the ADR file named in the context (in the worktree when it has one):
  - accept: `status: accepted`; edit: change the content as decided, then `status: accepted`;
    reject: `status: rejected` (the file stays).
  - Accepting an ADR that supersedes an older one also edits the old ADR: `status: superseded`
    and `superseded_by: <new id>`.
  - A rejection that undoes work already built adds a fix task, by the rules below.
  - Never create ADR files; no extra "reviewed" mark — the status change is the record.
- **Spec README** — for each confirmed or overturned pick, a row in the decision log (the next
  free ID from the context, the README's format; mark it as decided in review with today's date)
  and a row in the resolved questions table. Every improvement verdict is a decision-log row too:
  fix task (with its ID), new spec (with its name) or skip — a skip with its reason. The context names the line of each table's last
  row: read just around it before editing. For an archived spec, `<specsDir>/archive/<spec>/README.md`.
- **Fix tasks** for overturned picks, improvements decided as fix task and any other code fix —
  in the spec's `tasks.yaml`, plus one self-contained brief per task in `tasks/<ID>.md` (follow
  the write-spec skill when it is available): next free ID from the context, `needs` = the task
  whose choice is overturned; for an improvement the task of the deviation it is merged with, or,
  when no deviation names one, the tasks whose code it changes (from the improvement's files and
  the commits). Phase = that task's phase or the next one, a `size` (`XS` | `S` | `M` | `L` | `XL`) and
  `model` (`default` | `strong`) like comparable tasks. Only add tasks — never edit
  existing ones or `events.jsonl`; statuses change only through `specrun set`.
  Where the next `specrun run` will see them:
  - **Spec has a worktree** — edit the spec files there (the run reads that copy) and offer to
    commit them on the spec branch in that worktree before the run.
  - **No worktree, spec branch still exists** — `specrun run` reuses that branch, so edits
    committed elsewhere reach it only if the branch has them; check `git branch --merged` and
    tell the user to merge them into the branch, or delete a merged branch so the run creates it
    fresh from `HEAD`.
  - **Archived spec** — no tasks there; propose a small follow-up spec (write-spec) or list the
    fixes for the user.
- **New spec** for an improvement — write the request the **plan** skill starts from to
  `<tmpdir>/improve-request-<timestamp>.md` (the system temp dir): the problem, the agreed
  solution and its seam, the before/after sketch, the files, the affected feature ids, the
  deviations it explains and the ADRs touched. Then give the user the command
  `specrun plan -n <name> -f <path>` (`<name>`: kebab-case, no number, e.g. `deepen-calendar`).
  The request file is not a spec file: write no `tasks.yaml` for it here.
- Commit only when the user asks.

## 6. Finish

A compact summary: decisions (deviation or improvement → verdict → consequence), files changed,
fix tasks added, request files written with their `specrun plan` commands, and the next command
(`specrun run <spec>`) when there are fix tasks. Offer `specrun archive <spec>` when the spec is
merged and nothing is left open. Once Claude Code exits, specrun asks the user whether to mark
the deviations and improvements (not the ADRs) as reviewed, so a later `specrun review` skips
them — don't edit `events.jsonl` or `history.json` for that.
