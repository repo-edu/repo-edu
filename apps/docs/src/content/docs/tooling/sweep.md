---
title: Sweep
description: Find growing source files one at a time, judge whether each should be split and keep the refactor backlog
---

The sweep surfaces the largest Repo Edu source file nobody has judged at its current content, so
you can decide whether it should be split.

| Fact | Detail |
| --- | --- |
| Chat command | `/sweep` in Claude or Antigravity and `$sweep` in Codex, from the Repo Edu checkout |
| Owners | `../plan/home/claude/commands/sweep.md` owns the chat command; `tools/sweep/CLAUDE.md` owns the tool and its state files |

## Usage

```text
/sweep                          judge the largest unreviewed source file, record or act on
                                your answer, then stop; run /sweep again in a fresh chat
/sweep help | -h | --help | ?   show the usage
```

## Why it exists

An AI coder adds to source files without weighing their size. Nothing in its own work stops a file
from growing, so a sweep from outside is the one check it will not do for itself.

The sweep asks one question per file: should this file be split? You weigh whether the file holds
more than one responsibility, whether it has natural seams and whether it is too large to hold in
one reading. Size only decides which file you see first. A large file with one clear job passes.
No metric decides the verdict; the assistant reads the file and judges it in context. Coverage and
ownership questions belong to `pnpm area-view`, not here.

The default is to judge, not to act. A verdict is recorded and the work waits for `/refactor`.
Acting in the same chat, by planning or refactoring now, happens only when you choose it for that
file.

## The loop

The sweep is one half of a loop that ends when a refactor lands or a plan ships.

1. **Surface and judge.** `/sweep` runs `pnpm sweep`, reads the file it prints and asks for your
   verdict.
2. **Record.** A fine file goes to the skip cache and stays quiet until it changes. A file worth
   refactoring goes to the refactor backlog with its reason. Planning it now opens a plan and flags
   the file with the reason `planned in <stem>`.
3. **Drain.** Claude's [`/refactor`](/repo-edu/tooling/refactor/) takes the largest backlog file. It
   either refactors it inline and runs `pnpm sweep done <path>`, or routes it to a new plan and
   re-flags it as `planned in <stem>`.
4. **Close.** When a completed plan is archived, [loop-close](/repo-edu/tooling/close/) runs
   `pnpm sweep done --plan <stem>` and commits the staged backlog deletion. An aborted plan keeps
   its row.
5. **Resurface.** A refactor changes the file's content, so the file and any new sibling files
   come back in a later sweep for a fresh judgement.

## `/sweep`

`/sweep` handles one file per chat. Reading and judging a file fills the chat's context, and the
next file is read better in a fresh one. Ask explicitly to continue in the same chat.

### What it shows you

The assistant reads the surfaced file end to end and shows you the file, its verdict and the
reason. When the verdict is to refactor, it also answers whether the refactor needs a plan, with one
sentence of reason. That answer names the route for acting now: plan now or refactor inline now.
The [`/refactor`](/repo-edu/tooling/refactor/#what-it-shows-you) page gives the line it applies.
When an earlier plan on the file's primary area never reached its ready marker, the refactor needs
a plan too. Nothing is recorded or changed before you answer.

### Your answers

1. **Fine.** The assistant runs `pnpm sweep ok <path>`, which adds a row to the skip cache. The file
   stays quiet until its content changes.
2. **Flag for later.** The assistant runs `pnpm sweep flag <path> --reason "<why>"`, which writes a
   backlog row and hands the file to `/refactor`.
3. **Plan now.** The assistant opens `<topic>.md` in the plan checkout while the file is fresh, then
   runs `pnpm sweep flag <path> --reason "planned in <stem>"`. It leaves the new plan in
   `../plan/active/` and a backlog row. Without that flag the unchanged file would top every later
   sweep.
4. **Refactor inline now.** The assistant refactors the agreed files, folds any new file whose
   surface only extends another into that one and runs Repo Edu's checks and tests. It leaves the
   changed source files and records no verdict. It commits them as one Repo Edu commit only after
   you approve separately.
5. **Skip.** Nothing runs and nothing is recorded, so the file comes back next time.

You can also redirect the verdict in your own words; the five answers are the routes it can take.

### Afterwards

Whatever you answer, the assistant reports what it did and stops without surfacing the next file.

### Early stops

1. **The chat is not in the Repo Edu checkout.** The assistant names the current directory, warns
   that the sweep works on Repo Edu and waits. Move the chat to the Repo Edu checkout and run
   `/sweep` again.
2. **`pnpm sweep` prints `clean:`.** Every source file has a verdict at its current content. The
   assistant says so and stops without asking anything.
