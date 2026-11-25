---
name: glossary
description: The glossary standard — a repo's GLOSSARY.md holding the project's domain language in English with the Czech words used when assigning work. Use when creating, updating or reading the glossary, when a request or change introduces, renames or redefines a domain term, or when a word is used for two things — e.g. "update the glossary", "add a term", "what do we call X", "aktualizuj glosář", "přidej pojem", "vytvoř glosář".
---

# Glossary

`GLOSSARY.md` is the canonical domain language of the project. Code, specs, briefs, feature docs,
commit messages and questions to the user use its terms. Compressing a concept into a tight
definition is how the team agrees on what it is; a term the glossary defines is never renamed or
redefined silently.

The terms are English. Each term may list the **Czech** words the user says for it when assigning
work: they map the user's request onto the term — agents read them, but write the English term.

## Location and loading

`glossary` in `specrun.config.json` (default `specrun/GLOSSARY.md`) — the repo-relative file.
Without the file every glossary step is skipped.

The glossary is in every session's context through one import line in the project's `CLAUDE.md`:

```md
@specrun/GLOSSARY.md
```

(with the configured path). Planning, refinement, unattended runs and reviews all load
`CLAUDE.md`, so nobody has to open the file. When it is missing from `CLAUDE.md`, propose adding
it — don't add it without the user's OK.

## Format

See `templates/GLOSSARY.md`. In this order:

1. H1 `# <Project> Glossary`, then one or two sentences on the domain it covers.
2. `## Terms` — the entries; with natural clusters, `###` subheadings per area (e.g. `### Runs`,
   `### Specs`). A flat list is fine while the terms cohere.
3. `## Relationships` (optional) — one bullet per relation between terms, cardinality included
   ("A **Spec** holds one or more **Tasks**").
4. `## Flagged ambiguities` (optional) — words that were used loosely and how it was resolved.

An entry:

```md
**Task**:
One unit of work in a **Spec**, implemented in its own session from its own **Brief**.
_Czech_: úkol, task
_Avoid_: job, ticket
```

- Line 1: the term in bold with a trailing colon; an abbreviation as `**RPE (Rate of …)**:`.
- Line 2: the definition. `_Czech_:` and `_Avoid_:` are optional, each on its own line.
- One blank line between entries; entries sorted alphabetically within a section.

## Rules

- **Add a term only when it is agreed.** A term enters when it exists in the code or the user
  agreed to it (a refine decision). A word floated once in a conversation is not a term yet.
- **Domain terms only.** Concepts a user or a domain expert names (Spec, Task, Deviation) — not
  class names, libraries or generic programming words.
- **Be opinionated.** When several words exist for one concept, pick the best and list the rest
  under `_Avoid_`. The code should use the chosen term; a mismatch is a finding, not a second term.
- **Keep definitions tight.** One or two sentences. Define what the term IS, not what it does or
  how to use it — behaviour belongs in the feature map.
- **Use the glossary's terms inside definitions**, in bold the first time in an entry.
- **Czech is input, not output.** `_Czech_` lists the words the user actually uses, including
  English loanwords spoken in Czech ("spec", "task"). A Czech word that maps to two terms goes to
  `## Flagged ambiguities` with the resolution.
- **Flag ambiguities explicitly.** When a word meant two things, record the resolution:
  "'run' always means one `specrun run` invocation; one task's session is a **Session**."
- **Revise in place.** When a term's meaning changes, update its entry; never leave a stale
  definition or a duplicate entry.
- **Stay short.** The file is in every session's context. Prefer fewer, sharper terms; drop a
  term nobody uses any more.

## Using it

- **Reading a request:** map the user's words (Czech included) onto glossary terms. An unknown
  word for a known concept → use the term and add the word to `_Czech_` or `_Avoid_` later via the
  steps below. A new concept → it is a refine decision (name and definition), not your own pick.
- **Writing** code, specs, briefs, docs and questions: use the terms exactly, in English.

## Updating after a change

1. List the terms the change introduces, renames, redefines or removes, plus new Czech aliases
   the user used. In a spec they are in the decision log; otherwise ask the user to confirm them.
2. Add, edit or remove the entries; update `## Relationships` and `## Flagged ambiguities`.
3. A rename: put the old word under `_Avoid_` of the new term.
4. Check every term in a definition is itself defined, or plain English.

## No glossary yet

No file at `glossary`, or a glossary with no terms → bootstrap, with the user:

1. **Inventory** — collect candidate terms from cheap signals: `CLAUDE.md`, the feature map,
   decision logs of specs, type and module names of the domain layer, user-visible texts. Note
   synonyms and words used for two things. Write nothing yet.
2. **Review gate** — show the candidates (term, one-line definition, aliases to avoid). Resolve
   synonyms and ambiguities with `AskUserQuestion` (question rules: **refine** skill §3) and ask
   which Czech words the user uses for the core terms. Nothing is written before the user approves.
3. **Write** the file from the template with the approved terms.
4. **Final message** — propose the `CLAUDE.md` import line and the terminology sections of
   `CLAUDE.md` the glossary now covers; apply neither without an OK.

Unattended (an agent run by a spec): the brief gives the terms; skip the review gate and report
what you left out in the task notes.
