---
title: pnpm audit-round split
description: Compare designs for a source file and carry out a chosen move list
---

Run a split from either checkout. Give the source path relative to the Repo Edu root, or a word
that takes a file for you: `next` for the biggest due file or `next-retry` for the biggest file
that waits for a retry.

| Command | What it does |
| --- | --- |
| `pnpm audit-round split run <source>` | Design, pick and carry out the selected moves in one call. Always makes fresh designs, even when saved designs exist. |
| `pnpm audit-round split run (next \| next-retry) [n]` | Take the `n` biggest due or waiting files one by one (default 1) and run the whole split on each. |
| `pnpm audit-round split design (<source> \| next \| next-retry)` | Save fresh numbered designs and print their paths and the pick command. Changes no code. `--models` names the designers for this call. |
| `pnpm audit-round split pick (<source> \| next \| next-retry) <number>...` | Compare the source's saved designs with those numbers and print the apply command for the chosen one. Each source numbers its own designs from 1. Changes no code and writes no record. `--model` names the picker for this call. |
| `pnpm audit-round split try (<source> \| next \| next-retry) <number>` | Ask the move tool whether it accepts the source's saved design with that number. Changes no code and writes no record. |
| `pnpm audit-round split apply (<source> \| next \| next-retry) <number>` | Apply the source's saved design with that number without starting an assistant. |
| `pnpm audit-round split print (next \| next-retry) [n]` | Print the `n` biggest due or waiting files with their line counts (default 1). A waiting file also shows its recorded result. Starts no session and writes nothing. |

Add `-v` after the form name to see assistant tool calls, or `--plain` to keep full terminal
output without attaching to the local viewer, as in `split run -v --plain <source>`. `print`
takes neither option. `split` alone or `split -h` lists every form with the source path, saved
files, results and due rules.
`split run -h` prints the help for one form, says what a source is when the form takes one and
points to `split -h` for the rest. A source belongs to a package under `apps/`, `packages/` or
`tools/`.

## Splitting due files

A source file is **due** when it is longer than `split.lineFloor` (default 500 lines) and either
has no entry in `../plan-evidence/splits/records.json` or has grown by at least `split.growthBound`
lines (default 200) since its recorded line count. Shrinking or small edits do not make a judged
file due again. Both thresholds are required settings under `split` in
`tools/audit-round/settings.json`.

`split print next [n]` shows which files `split run next [n]` would take. `split design next`
designs the biggest due file without writing a record, so running it again adds designs to the same
file. `split pick next <number>...` picks among that file's designs for the same reason,
`split try next <number>` tries one of them and `split apply next <number>` applies one, as in
`split design next`, `split pick next 1 2` and `split apply next 1`. An apply that records a result
takes the file off the due list, so the next call with `next` takes the following file.

`split run next [n]` takes up to `n` due files one after the other. Every taken file counts towards
`n`, whatever its result. The call moves on after `made`, `fine`, `blocked` and `skipped` (never
taking a file a second time in the same call), and stops after `checks-failed`, a failed
session or running out of due files. It ends with one numbered entry per file that reached a
result: its result and path, then its message. Like `split run <source>`, it always makes fresh
designs even when saved designs exist; use `split apply` to carry out a saved design.

Each file's opening line gives its number in the call:

```text
Split of packages/domain/src/roster.ts (file 2 of 5)
```

The line repeats above each later phase of that file. The second number is `n`, or the number of
due files when fewer are due. The entries at the end use the same numbers.

After the entries, one line counts the files the call took by result. The last line gives the
run time of the whole call and the average per counted file:

```text
5 files taken: 1 made, 2 fine, 1 blocked, 1 skipped.
Run time 1:12 h, average 14:31 min per file.
```

The count leaves out a result that no file had. Each time shows hours and minutes from one hour on,
minutes and seconds from one minute on and seconds below that, as `42 s`. When a session fails, that
split's failure lines and rerun command come first. The entries of the files before it follow. The
count names the failed file as `1 session failed` and the average includes it. When the first file's
session fails, the failure lines stand alone.

Run one `split run next` call at a time. Two calls at once take the same due files and repeat each
other's work.

## Retrying files that wait

A file **waits for a retry** when its latest split ended as `blocked` or `checks-failed`. Neither
result split the file, and neither makes it due again:

1. `blocked` means moves of whole statements cannot divide the file as it stands, or the move tool
   refused the chosen moves. The result names its cure after the word, as `blocked (lift)`, and its
   message says what stands in the way. The table below says what each cure asks of you.
2. `checks-failed` means the moves were made, a check or test failed and the files were restored.
   The message names the failed command and its log. The cure is whatever made the check fail,
   which can be a fault in the moves or one that was already in the working tree.

| Cure | What stands in the way | What you do |
| --- | --- | --- |
| `lift` | A seam lies inside one function, class, hook or test group. A hand edit that keeps behaviour can make it a top-level statement, and no state changes its owner. | Ask a chat to make the edit, then retry the file. |
| `plan` | Freeing the seam changes who owns state or what other files rely on, or the split needs a new area. | Decide whether the redesign is worth a plan. The file stays whole until that plan lands. |
| `tool` | The move tool refused the moves or cannot carry them out. | Read the message. Fix the tool, or retry the file for another design. |

A designer names the cure and judges a lift by the file as it would stand afterwards. A lift that
only regroups the code is no cure, so such a file is `fine` or needs a plan. The runner gives
`tool` itself when the move tool refuses the chosen moves.

A waiting file is not due again until it grows, so `next` passes it by. Every report on the due
list therefore ends with a count of the waiting files, when there are any:

```text
2 source files wait for a retry: split print next-retry
```

Once you have removed the cause, use `next-retry` wherever you would use `next`:

```bash
pnpm audit-round split print next-retry 5
pnpm audit-round split run next-retry
pnpm audit-round split design next-retry
```

`split print next-retry` shows each file's recorded result after its line count, and a blocked
file's cure with it. `next-retry` takes the biggest waiting file by its current line count,
whatever its size. A file leaves the list when its record becomes `made` or `fine`. If a shipped
plan resolves the blocker and the file should stay whole, the plan's close records `fine`.
If the redesign makes a later split possible, the file still waits for that retry.
A run that ends as `blocked` again leaves the
file on the list, and one `split run next-retry [n]` call takes each file once. A waiting file
that has also grown by `split.growthBound` lines is due as well, so both words can take it.

## Choosing the models for one call

`split design` and `split pick` take their models from `split.designers` and `split.picker` in the
runner settings. An option replaces them for one call:

```bash
pnpm audit-round split design packages/domain/src/roster.ts --models atx,gbx
pnpm audit-round split pick packages/domain/src/roster.ts 1 2 --model atx
```

`--models` takes a list of names or tags separated by commas or spaces, in the same form as
`--auditor` on a round: `claude`, `codex`, `gemini` or a tag such as `atx`. Each entry runs one
designer at normal density, in the order written. `--model` takes one entry. A field the tag leaves
out uses the assistant's default selection.

To compare pickers, run `split pick` once per picker, each with its own `--model`. The calls can
run at the same time in separate terminals. Each writes its own pick report and no call changes
which files are due.

## How the choice works

Each entry of `split.designers` in the runner settings reads the file independently. Normal density
favours fewer files when the costs balance. Coarse density separates a group only where changes to
it almost never need the rest. The designers can propose moves, leave the file whole or say the
split is blocked.

Use the printed pick command or give the design numbers you want to compare. You can mix designs
from different design calls on the same version of the file. The pick skips if a named design's
source hash differs from the current file. A fresh picker reads the named designs in number order
and may repair a fault in one list. If the designs agree on keeping the file whole, or on its being
blocked with the same cure, the runner uses that result without a picker session, and `split pick`
names the first of those designs. Blocked designs that name different cures go to the picker.

The move tool tries a design when `split apply` or `split run` carries it out, or when you ask with
`split try`. A pick tries nothing, so its picker starts at once and picks run side by side without
waiting for each other. A picker can choose a list the tool refuses. `split apply` then ends as
`blocked (tool)` and writes no file, and you can pick again from the other designs.

To learn whether the tool accepts a design before you apply it, run `split try` with the design's
number. It starts no assistant and ends with one of three words:

| Ending | What it means |
| --- | --- |
| `Try 1: clean` | The tool accepts the moves, so `split apply` would write them and run the checks. |
| `Try 1: refused` | The tool cannot carry out the moves. Its reason follows on the next lines. |
| `Try 1: changed` | The source no longer holds the content the design was made from. |

A try takes minutes on a large file. It changes no code and records nothing, so the file stays
due. A no-split design holds no moves, and the call refuses it.

A pick prints its choice, the paths of its report and of the chosen design, and a `split apply`
command with the source and the chosen design's number, such as
`pnpm audit-round split apply packages/domain/src/roster.ts 1`. The chosen design can hold moves
or a no-split result. An unchanged pick keeps the designer's number and file. A repair takes the
next available design number. Its opening names the picker, the design it repaired as `Picked:`
and each other compared design as `Not picked:`. Give `split apply` the number of any saved design
of the source, whether a designer wrote it or the picker repaired it. A no-split design gives its
saved reason.

A pick only advises. It writes its report and any repaired design, and nothing else changes until
you apply a design. Applying a no-split design records its `fine` or `blocked` for the file.

## What a call prints

A designer's and a picker's progress text prints as it arrives when running in plain terminal
mode, under a stamp such as `[design 2] 01:39  split 01:39  run 01:43` (while attached to the
local viewer, the terminal prints the viewer URL, opening box, phase starts/ends, runner steps
and result lines and omits prose, models tables, `-v` tool lines and the live status bar). The
three times are the session's, the split call's and the whole command's. Each piece of the
runner's own work prints a start line and an end line with its time:

```text
[try 4] starting
[try 4] 00:41  clean
[pnpm check] starting
[pnpm check] 01:02  passed
```

The steps are the move tool's trial (`try <design number>`), `pnpm check`,
`pnpm test <package>`, the commit and, when another split call holds the lock, `lock wait`. The
line above the result gives the totals, as `Split time 03:44, run time 03:48.` Designs and pick
reports are saved as files and the call prints their paths. A failed check's output goes to the
call's log and the result names that log.

## Results

A run, design, pick or apply ends with the line `Split result: <result>` and a message below it.
`split try` and `split print` print no result.

| Result | What happened |
| --- | --- |
| `designs-saved` | The designs are saved and the message gives the pick command. |
| `designed` | The pick chose a design; the message names its path. |
| `made` | The split passed the checks and package tests and was committed. |
| `fine` | The source can stay whole. |
| `blocked` | Moves of whole statements cannot divide the file as it stands, or the tool refused the moves. The result names its cure, as `blocked (lift)`, and the message says what stands in the way. |
| `skipped` | The source changed or a path the call would write has local edits. |
| `checks-failed` | A check or test failed. The affected files were restored. The message names the failed command and the log that holds its output. |

A package can keep an ownership table at `references/ownership.md` that names each file directly
under its `src/`, as the audit-round tool does. A split of such a file adds each file it creates
beside the source to the source's row, in the same commit. Local edits to the table make the call
end as `skipped`.

`split run` and `split apply` calls that end as `made`, `fine`, `blocked` or `checks-failed`
record the result, a blocked result's cure, the line count and the message in
`../plan-evidence/splits/records.json`, sorted by
source path. `split design`, `split pick` and `split try` record nothing, whatever their result. For
`made`, the runner records the committed source and each move target at their post-check line
counts, leaving files changed only to repoint imports unrecorded. Calls ending as `skipped` and
failed sessions write no record either.

Every call keeps its own log, numbered designs, pick reports and writers' records directly in
`../plan-evidence/splits/<source path>/`, whether it finishes or fails. Pick report numbers count
separately from design numbers. A failed session prints the reason, session ID and rerun command.
A design retry starts fresh designers and keeps any `--models`. A picker retry uses the same design
numbers with a fresh picker, including after a failed picker in `split run`, and keeps any
`--model`.
