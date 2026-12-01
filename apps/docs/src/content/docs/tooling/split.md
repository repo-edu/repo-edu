---
title: pnpm audit-round split
description: Compare designs for a source file and carry out a chosen move list
---

Run a split from either checkout. Give the source path relative to the Repo Edu root.

| Command | What it does |
| --- | --- |
| `pnpm audit-round split run <source>` | Design, pick and carry out the selected moves in one call. Always makes fresh designs, even when a saved list waits. |
| `pnpm audit-round split run next [n]` | Take the `n` biggest due files one by one (default 1) and run the whole split on each. |
| `pnpm audit-round split design <source>` | Save fresh numbered designs and print their paths and the pick command. Changes no code. |
| `pnpm audit-round split design next` | Design the biggest due file without changing code. Leaves the file due. |
| `pnpm audit-round split pick <source> <design>...` | Compare the named designs and print the apply command if the pick has moves. |
| `pnpm audit-round split apply <move list>` | Apply the committed list or a saved design without starting an assistant. |
| `pnpm audit-round split print-next [n]` | Print the `n` biggest due files with their line counts (default 1). Starts no session and writes nothing. |

Add `-v` after the form name to see assistant tool calls, as in `split run -v <source>`. `split`
alone or `split -h` lists every form and `split run -h` prints the help for one form. A source
belongs to a package under `apps/`, `packages/` or `tools/`.

## Splitting due files

A source file is **due** when it is longer than `split.lineFloor` (default 500 lines) and either
has no entry in `../plan-evidence/splits/records.json` or has grown by at least `split.growthBound`
lines (default 200) since its recorded line count. Shrinking or small edits do not make a judged
file due again. Both thresholds are required settings under `split` in
`tools/audit-round/settings.json`.

`split print-next [n]` shows which files `split run next [n]` would take. `split design next`
designs the biggest due file without writing a record, so running it again adds designs to the same
file.

`split run next [n]` takes up to `n` due files one after the other. Every taken file counts towards
`n`, whatever its result. The call moves on after `made`, `fine`, `needs-plan` and `skipped`
(never taking a skipped file a second time in the same call), and stops after `checks-failed`, a
failed session or running out of due files. Unless a session failed, it ends with one summary line
per file taken. Like `split run <source>`, it always makes fresh designs even when a waiting move
list exists; use `split apply` to carry out a waiting list.

Run one `split run next` call at a time. Two calls at once take the same due files and repeat each
other's work.

## How the choice works

Each entry of `split.designers` in the runner settings reads the file independently. Normal density
favours fewer files when the costs balance. Coarse density separates a group only where changes to
it almost never need the rest. The designers can propose moves, leave the file whole or say the
split needs a plan.

Use the printed pick command or give the design numbers you want to compare. You can mix designs
from different design calls on the same version of the file. The pick skips if a named design's
source hash differs from the current file. The runner tries the proposed moves in memory. A fresh
picker reads the named designs in number order and may repair a fault in one list. If the designs
agree on keeping the file whole or needing a plan, the runner uses that result without a picker
session. If the tool refuses every list and there is no other design, the split needs a plan.

A pick with moves prints a `split apply` command with a numbered plan path such as
`../plan/splits/packages/domain/src/roster.01.mv.md`. An unchanged pick keeps the designer's number.
A repair takes the next available design number. Its opening names the picker, the design it
repaired as `Picked:` and each other compared design as `Not picked:`. To choose a design
yourself, pass its path from the evidence repo to `split apply`. A no-split design gives its saved
reason and leaves any earlier list in place.

## Results

The last line begins with `SPLIT RESULT:` and gives the result, the source hash and a message.

| Result | What happened |
| --- | --- |
| `designs-saved` | The designs are saved and the message gives the pick command. |
| `designed` | The plan repo holds the chosen move list. |
| `made` | The split passed the checks and package tests and was committed. |
| `fine` | The source can stay whole. |
| `needs-plan` | The division needs a plan or the tool refused the moves. |
| `skipped` | The source changed or a path the call would write has local edits. |
| `checks-failed` | A check or test failed. The affected files were restored. |

The committed list is read from Git, so local edits to its working copy can stay in place. When
publishing a design, the runner protects both the destination and the older list it would remove.

Calls that end as `made`, `fine`, `needs-plan` or `checks-failed` record the result, line count and
message in `../plan-evidence/splits/records.json`, sorted by source path. For `made`, the runner
records the committed source and each move target at their post-check line counts, leaving files
changed only to repoint imports unrecorded. For `checks-failed`, the record keeps only the first
line naming the failed command while the split log keeps the full output. Calls ending as
`designs-saved`, `designed` or `skipped`, and failed sessions, write no record.

Every call keeps its log, numbered designs, pick reports and writers' records directly in
`../plan-evidence/splits/<source path>/`, whether it finishes or fails. Pick report numbers count
separately from design numbers. A failed session prints the reason, session ID and rerun command.
A design retry starts fresh designers. A picker retry uses the same design numbers with a fresh
picker, including after a failed picker in `split run`.
