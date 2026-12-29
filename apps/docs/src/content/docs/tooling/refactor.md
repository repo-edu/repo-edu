---
title: /refactor
description: Work through source files that the sweep marked for refactoring
---

`/refactor` drains the refactor backlog that [`/sweep`](/repo-edu/tooling/sweep/) builds: it takes
the largest flagged file, says whether its refactor needs a plan, and acts only on your go.

| Fact | Detail |
| --- | --- |
| Runs in | Claude only, in the Repo Edu checkout |
| Owner | `../plan/home/claude/commands/refactor.md` |

## Usage

```text
/refactor                          take the largest flagged Repo Edu file, say whether it needs a
                                   plan, then on go refactor inline or route to a plan, walk to
                                   the next
/refactor help | -h | --help | ?   show the usage
```

`/sweep` flags files one at a time; this command works through the flagged backlog. Its place in
the loop is described on the [Sweep](/repo-edu/tooling/sweep/#the-loop) page.

## What it shows you

The command runs `pnpm sweep queue` and takes the first entry as the head. It rereads that file and
tells you why it was flagged, the recorded reason and its read of the split. Then it answers
whether the refactor needs a plan, with one sentence of reason. A refactor that changes a listed
file always needs a plan. Any other refactor is made inline, unless designing it and having the
design reviewed first is likely to improve the result enough to justify the planning rounds. The
reason says what a plan would add. The answer decides the route, so you are not asked to choose it.

1. **An earlier plan on the file's primary area never reached its `ready` marker.** The refactor
   needs a plan too, under a wide name that states the problem.
2. **The file no longer matches its reason.** It says so and recommends dropping the stale entry.

Nothing changes before your go. You can push on the answer, ask how hard it is or what the seams
are first.

## Your answers

1. **Go on refactor inline.** The assistant refactors the agreed files, folds any new file whose
   surface only extends another into that one, and runs Repo Edu's checks and tests. It asks before
   committing. After an approved commit it runs `pnpm sweep done <path>`, which removes the backlog
   row. It leaves the refactored source in one Repo Edu commit.
2. **Go on route to a plan.** The assistant writes the plan's init while the file is fresh. It
   proposes `../plan/active/<topic>.md` when the plan already settles its shape choices and
   `<topic>-widen.md` when some are still open. It asks before committing the `<stem>/init`. After
   an approved commit it runs `pnpm sweep flag <path> --reason "planned in <stem>"` and prints
   `pnpm audit-round run <stem>` as the next command. It leaves the new plan and a backlog row that
   names it.
3. **Go on dropping a stale entry.** The assistant runs `pnpm sweep done <path>` and leaves no
   commit.
4. **Name the other route.** Go applies the route you name instead of the assistant's answer.

## Afterwards

After one entry is done the command reads the next queue head and repeats. Tell it to stop, or let
it run until the queue is empty. A refactored file changes content, so it and any new sibling files
come back in a later `/sweep` for a fresh judgement.

## Early stops

1. **The queue is empty.** `pnpm sweep queue` prints `queue: empty.`; the command says so and stops.
2. **You asked for help.** It prints the usage and stops.
