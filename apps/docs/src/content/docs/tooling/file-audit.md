---
title: pnpm audit-round file-audit
description: Audit standing source files for serious faults, fix small ones and collect redesign seeds
---

Run a file audit from either checkout. Name one source file relative to the Repo Edu root, or use
`next` to walk unread files across areas.

| Command | What it does |
| --- | --- |
| `pnpm audit-round file-audit run <source>` | Run a chain of rounds on the named source file, also when it has a record. The new record replaces the old one. |
| `pnpm audit-round file-audit run next [n]` | Run a chain on up to `n` unread due source files one after another (default 1), walking primary areas in turn. |
| `pnpm audit-round file-audit run next [n] --area <area>` | Run a chain on up to `n` unread due source files of one primary area or cover area. |
| `pnpm audit-round file-audit print next [n] [--area <area>]` | List the files `run next` would take, with their primary area, role and line count. Starts no session and writes nothing. |
| `pnpm audit-round file-audit print` | List every stored seed and count files read, sound files, findings fixed and seeds, in total and per primary area. Starts no session and writes nothing. |

Add `-v` after `run` to see assistant tool calls, as in `file-audit run -v next 5`. `file-audit`
alone or `file-audit -h` lists all four forms with the due rules, records and caveats.
`file-audit run -h` and `file-audit print -h` show only their own forms. A source belongs to a
package under `apps/`, `packages/` or `tools/` and must be committed at `HEAD`.

## How a file audit works

Each file runs as an automatic chain of rounds using the `fileAudit` settings block in
`tools/audit-round/settings.json` (by default one Opus auditor and one Opus vetter at xhigh
effort). The first coder fixes accepted findings that need no plan.

1. **Audit.** The auditor reads the file whole under
   `.agents/skills/audit/references/file-audit.md`, follows calls and state into other files as far
   as a fault leads and reports only tier A or B faults with numbered steps and a concrete wrong
   result. Before reporting a fault, it reads shipped plans in `../plan/archive/` behind the code so
   settled designs are not reported. It states once per finding whether fixing it needs a plan
   (changing state ownership, what other files call, pass or read, or a listed file).
2. **Vet and rebuttal.** The vetter checks each finding, its tier, its correction (or its three
   seed fields: name, scope and files) and drops repeats of known seeds without re-asking whether a
   plan is needed. Any contest goes to your ruling because every finding enters at tier A or B.
3. **Fix or seed.** The fix applies kept findings that need no plan and commits them in Repo Edu
   under `<file-label>/file-audit`. Findings that need a plan stay untouched in code and are stored
   as seeds in the file's record. Sound rounds and seed-only rounds land no commit.
4. **Repeat or end.** If the round applied a tier A or B fix, the auditor reads the file again so
   the fix is checked for regressions. Kept seeds and C or D fixes do not start another read. The
   chain ends at the first round that fixes no tier A or B finding (or at `maximumAutomaticRounds`)
   and writes the file's record to `../plan-evidence/file-audits/records.json`.

Before each audit, the runner looks up stored seeds from other files' records (and earlier rounds
of the same chain) whose `files` field names the audited source and hands them to the audit and vet
so cross-file redesigns are stored once. A named re-read starts fresh without the file's own
previous record so the new record replaces old seeds once a redesign has shipped.

## How the due list chooses files

`file-audit print next [n] [--area <area>]` shows the exact order `file-audit run next` will take.
The due list reads the architecture check's source inventory, area model and import graph (all
imports, type imports included):

- Test files (`__tests__/` and `.test.ts`/`.test.tsx`) and re-export-only barrel files are left out.
  In the import graph, re-export-only files pass their imports through so a file importing a barrel
  counts the area files behind it.
- Inside an area, **coordinators** (files that import more files of that area than files of that
  area import them, including files imported by none that import at least one) come before other
  files, each group biggest first.
- **Width order (default):** each eligible file keeps a fixed 1-based place in its primary area
  across all eligible files, read or not. Unrecorded files sort by place first and line count
  second, so every primary area gets one read before any gets its second, and depth or named reads
  do not disturb width order.
- **Depth order (`--area <area>`):** zooms in on one primary area or cover area (such as
  `cover-llm-runtime`). For a cover area, intra-area import counts treat the cover's files as the
  area. An unknown area name is refused with the valid primary and cover area names.
- **Continuing a stopped chain:** a file whose chain stopped midway has no record yet and is placed
  first ahead of unstarted due files (marked `continuing` in `print next`), so rerunning
  `file-audit run next` or `file-audit run <source>` continues it before opening a new file.

Each round title in `file-audit run next` gives the file's place in the call:

```text
File audit of packages/domain/src/validation.ts (file 2 of 5, round 1)
```

When a call finishes (or stops after completing earlier files), it prints one numbered entry per
completed file, a count of its results and the run time with its average per file:

```text
1. sound — packages/domain/src/types.ts
2. findings — packages/domain/src/validation.ts (1 finding fixed, 1 seed)

2 files read: 1 sound, 1 with findings (1 finding fixed, 1 seed).
Run time 24:10 min, average 12:05 min per file.
```

Run one `file-audit run next` call at a time. Two calls at once take the same due files and repeat
each other's work.

## Reading seeds and counts

`pnpm audit-round file-audit print` reads `../plan-evidence/file-audits/records.json` without
starting assistants or running the import graph. It prints:

1. **Seeds:** every stored seed once, sorted by tier and rarity, with its name, tier, rarity (and
   harm when non-ordinary), scope and every file it names, so you can pass over rare ones and open
   a plan from seeds that share an owner.
2. **Per primary area:** counts of files read, sound files, findings fixed and seeds per primary
   area so you can see where to zoom in with `--area`. A seed counts once for every distinct primary
   area its files name, even if that area has zero read files yet. Cover areas have no rows here;
   pick a cover area from the seeds when one concern spans several primary areas.
3. **Total:** one closing line counting total files read, sound files, findings fixed and each seed
   once.

## Files and records

Each source file's round files and `<file-label>-rounds.json` live directly in
`../plan-evidence/file-audits/<source path>/`, never in `../plan-evidence/active/`. The shared
record file `../plan-evidence/file-audits/records.json` sits beside the source folders. See
[Find round outputs](/repo-edu/tooling/find-round-outputs/#file-audit-outputs) and
[Recover a run](/repo-edu/tooling/recover-run/).
