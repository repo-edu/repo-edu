---
title: pnpm audit-round init
description: Turn a topic's requirements files into one committed initial plan
---

`pnpm audit-round init` turns a topic's current requirements files into one committed
`<stem>/init` plan. The requirements files live in the evidence repo, the sibling checkout
`../plan-evidence/`, in its `active/` folder. The plan lands in the plan checkout, the sibling
checkout `../plan/`, in its `active/` folder. Independent designers each propose a
solution without seeing each other's work, and one fresh picker chooses or combines compatible
parts, completes the plan at A/B precision with an outlined implementation plan and commits it.
This command stops after the commit. To continue automatically through the first audit and on to
close, start with [`pnpm audit-round run <stem>`](/repo-edu/tooling/full-plan-run/).

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root (macOS and Linux) |
| Owners | `tools/audit-round/references/commands.md` and `tools/audit-round/src/plan-init.ts` own the command. `../plan/.agents/references/requirements-contract.md`, `../plan/.agents/skills/plan-design/references/workflow.md` and `../plan/.agents/skills/plan-pick/references/workflow.md` own the requirements contract and the two phases |

## Usage

```text
pnpm audit-round init <stem>            design, pick and commit an initial plan
pnpm audit-round init -v <stem>         show tool calls as well as assistant text
pnpm audit-round init --plain <stem>    keep full terminal output instead of attaching to the viewer
pnpm audit-round init -h | --help       show the command's help
```

Supply `<stem>` as a bare plan stem without a directory path (`.md` and `-widen` endings are
stripped).

## Inputs

Each contributing chat writes one requirements file in `../plan-evidence/active/` and updates it
in place. Use the same short label of lowercase letters and digits for `<chat>` in both names.
Leave the files uncommitted. Only the runner commits `../plan-evidence/`, and `init` commits it
when the call ends.

- `<stem>.requirements.<chat>.md` describes the problem, wanted behaviour and limits. It can include
  solution-free examples. Every designer and the picker read this file.
- `<stem>.statements.<chat>.md` is optional. It holds user statements or evidence that name a
  solution. Only the picker receives this file, after all designs are saved.

Choose a fresh `<stem>` that no earlier plan has used, including plans under `../plan/archive/`.
The runner reads a stem's whole Git history, so reusing an archived stem counts earlier steps and
markers towards the new plan. Keep the same stem when retrying an unfinished `init` call.

During an `init` call, the designers read the requirements files when the call starts. The picker
reads the requirements files and any picker-only statements files later, after every designer has
ended. A change made during a call can reach the picker or the ending evidence commit without
reaching the designers, so input changes belong between calls. Answering a picker's question
already happens after its call has ended, and chats need no check before editing.

## Behaviour

1. **Preflight.** Before starting any assistant, the command checks that no active plan already
   exists at `active/<stem>.md` or `active/<stem>-widen.md`, that neither target plan path has
   uncommitted changes (including a staged deletion) and that at least one
   `<stem>.requirements.<chat>.md` file exists. Unrelated staged and unstaged edits in the plan
   checkout stay untouched because the picker commits only the new plan path.
2. **Independent designs (`plan-design`).** The command claims `<stem>-init-<call>.log` in
   `../plan-evidence/active/` and runs every entry in `planDesign.designers` (from
   `tools/audit-round/settings.json`) side by side in fresh read-only sessions from the plan
   checkout. Each designer reads only the current requirements files and answers four questions:
   structure, behaviour, choices and feasibility. Once every designer has ended, the runner saves
   all finished designs together as `<stem>-init-<call>-design-<n>.<tag>.md`. If any designer
   fails, the run stops before the picker.
3. **Architecture choice and `init` commit (`plan-pick`).** When every designer succeeds, one fresh
   session on `planDesign.picker` reads the current requirements files, any original-statements
   files and only this call's saved designs. It chooses or combines compatible decisions, completes
   the plan with an outlined implementation plan and audit ranges, chooses widening
   (`active/<stem>-widen.md`) or detailing (`active/<stem>.md`) and commits `<stem>/init`.
4. **Unresolved product choice.** If the picker finds a product choice only you can settle, it stops
   before writing any plan and prints the question as its failure reason. Answer in a contributing
   chat so it updates its requirements file in place, then run `pnpm audit-round init <stem>` again.
   Every call runs all designers again from scratch; earlier calls' designs stay in
   `../plan-evidence/active/` as evidence only.
5. **Evidence commit.** Like the other round-file commands, `init` commits `../plan-evidence/` at
   its end (requirements files, original-statements files, call log and saved designs), whatever
   its outcome. When the plan later closes, loop-close archives all of these files under
   `../plan-evidence/archive/<stem>/`.

## Output

1. **Saved designs** in `../plan-evidence/active/<stem>-init-<call>-design-<n>.<tag>.md` and the
   call log `<stem>-init-<call>.log`. The log lists each designer's status, any failure reason
   and the saved paths. Open the Markdown files to read the four answers.
2. **The `init` commit** `<stem>/init <tag>: <sentence>` in the plan checkout creating
   `active/<stem>-widen.md` or `active/<stem>.md`.

On success, the command prints the saved design paths, `Committed <sha>: <subject>`,
`Plan: <path>`, `Plan init time <init>, run time <run>.` and `Plan init finished.`. Ordinary
planning audits (`pnpm audit-round round <stem>` or `pnpm audit-round run <stem>`) take over from
there.

## Refuses when

The runner prints `audit-round: <reason>` and starts no assistant. A missing stem is a refusal
from the argument parser, which prints its own `error:` line without that prefix.

1. **An active plan already exists** at `active/<stem>.md` or `active/<stem>-widen.md`.
2. **Either target plan path has uncommitted changes** at `active/<stem>.md` or
   `active/<stem>-widen.md` (including a staged deletion).
3. **No `<stem>.requirements.<chat>.md` file exists** in `../plan-evidence/active/`.
4. **The stem is missing, empty or a path** (exits with status `2` and commits nothing in
   `../plan-evidence/`).
