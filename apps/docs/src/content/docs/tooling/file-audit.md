---
title: pnpm audit-round file-audit
description: Audit standing source files for serious faults, collect redesign seeds and run side-by-side seed tries
---

Run a file audit from either checkout. Name a source file relative to the Repo Edu root or use
`run next` to walk unread files across areas. You can try fixes for stored seeds one at a time
or in a batch before opening a plan.

| Command | What it does |
| --- | --- |
| `pnpm audit-round file-audit run <source>` | Run one file audit on the named source file, also when it has a record. The new record replaces the old one. |
| `pnpm audit-round file-audit run next [n]` | Run one file audit on up to `n` unread due source files one after another (default 1), walking primary areas in turn. |
| `pnpm audit-round file-audit run next [n] --area <area>` | Audit up to `n` due files in the primary or cover areas that match an ID or prefix. |
| `pnpm audit-round file-audit build <seed>` | Start or continue a try on the named seed. Each coder works on a separate branch in `repo-edu-tries`. Read the report before choosing a chain to keep. |
| `pnpm audit-round file-audit build next [n]` | Try up to `n` open seeds one at a time (default 1). Continue unfinished tries first, then take untried seeds in `print seeds` order. |
| `pnpm audit-round file-audit print pending` | List completed tries awaiting a decision, oldest first, with report paths and the commands to keep a chain or pass. |
| `pnpm audit-round file-audit pass <seed>` | Dismiss this try from reminders. The seed stays open and the report and copies stay available. |
| `pnpm audit-round file-audit keep <seed> <coder>` | Apply one chain to Repo Edu once the try has stopped. Archive every build before removing the working folders and local build branches. Starts no session and runs no checks. |
| `pnpm audit-round file-audit fixed <seed> <commit>...` | Mark the named seed as fixed by one or more Repo Edu commits, for a seed fixed outside a try. Running it again replaces the list. Starts no session and runs no checks. |
| `pnpm audit-round file-audit print next [n] [--area <area>]` | List the files `run next` would take, with their primary area, role and line count. Starts no session and writes nothing. |
| `pnpm audit-round file-audit print areas` | List every primary and cover area ID in alphabetical order, one per line. |
| `pnpm audit-round file-audit print seeds [n] [--all]` | List open seeds without tables or try reports. Give `n` to limit the list or add `--all` to include fixed seeds. Starts no session and writes nothing. |
| `pnpm audit-round file-audit print` | List every stored seed with its state, counts per primary area, open and fixed seed totals, one table per auditor with a two-auditor missed-faults estimate, each seed's current try report and a table comparing coders. Starts no session and writes nothing. |

Add `-v` after `run` or `build` to see assistant tool calls, or `--plain` to keep full terminal
output without attaching to the local viewer, as in `file-audit run -v next 5` or
`file-audit build --plain create-result`. `keep`, `pass`, `fixed` and `print` take neither option.
`file-audit` alone or `file-audit -h` lists all forms with the steps after a file audit, the
due rules, records and caveats. Add `-h` after a subcommand to see its forms. A source belongs to a
package under `apps/`, `packages/` or `tools/` and must be committed at `HEAD`.

## How a file audit works

Each file runs as one round using the `fileAudit` settings block in
`tools/audit-round/settings.json` (by default Claude Opus and Gemini Neon at xhigh effort as
parallel auditors, Claude Opus as vetter and Claude Opus as merger). The first coder of top-level
`coders` fixes accepted findings that need no plan. The nested `fileAudit.seedTry` block directly
after `fileAudit.merger` lists the coders (by default Gemini Neon and Claude Opus at xhigh effort),
auditors and vetters (by default Claude Opus at xhigh effort) used by seed tries. Top-level
`implementationSelfVetExclusions` (by default `[]`, directly after `fileAudit`) removes an excluded
assistant from vetting its own audits in both `fileAudit` and `fileAudit.seedTry`, refusing a round
or slot whose filtered panel would be empty.

1. **Parallel audits.** Every auditor in `fileAudit.auditors` reads the file whole side by side
   under `.agents/skills/audit/references/file-audit.md`, follows calls and state into other files
   as far as a fault leads and reports only tier A or B faults with numbered steps and a concrete
   wrong result. The steps show how the program reaches the state that causes the fault.
   If no path supports it, the auditor lists the issue as `not raised` in the report's opening.
   The auditor also reads the shipped plans behind the code in `../plan/archive/` so settled
   designs are not reported. It states once per finding whether fixing it needs a plan
   (changing state ownership, what other files call, pass or read, or a listed file). An empty
   report ends that auditor's review. The round ends sound without a fix only when every
   auditor reports zero findings.
2. **Per-report vet and rebuttal.** Each non-empty report runs its own vet panel (filtered against
   that report's auditor under `implementationSelfVetExclusions`) and optional rebuttal side by
   side. Before checking ratings, each vetter independently checks how the numbered steps can
   happen, including how the starting state can arise. The vetter drops a finding if nothing
   stands and revises it if the remaining evidence changes what should land. The vetter checks
   the tier and either the correction or the seed's name, scope and files. Vetters drop repeats
   of known seeds and keep the auditor's decision on whether a plan is needed.
3. **Merge and one ruling wait.** When two or more reports hold findings, one fresh read-only
   `merge` session on `fileAudit.merger` joins findings naming the same cause in code into one
   numbered list without dropping any finding or deciding any contest. The runner derives every
   open question from the merge's groups in one wait after the merge: open contests, splits and
   referrals; one fault with two different plan answers; and one fault that one report's review
   kept while another's dropped. When the disputed findings of one fault had different vet panels,
   the wait asks one winner per disputed finding against its own panel while keeping any choice on
   the fault; when every disputed finding of a fault had the same panel, it asks one winner for the
   fault against that panel. When only one report holds findings (or when `fileAudit.auditors`
   lists one entry), no merge runs.
4. **Fix or seed.** One fix runs on the merged list (using merged entry numbers in commit bullets
   and returned seeds) or on the sole non-empty report. It applies kept findings that need no plan
   and commits them in Repo Edu under `<file-label>/file-audit` with the merger's tag after a merge
   (or the sole non-empty auditor's tag when no merge ran) and every audit's model in the commit
   body. Findings that need a plan stay untouched in code and are stored as seeds in the file's
   record. Sound rounds and seed-only rounds land no commit.
5. **Notice and record.** The file audit ends after that round: no auditor reads the file again, no
   commit audit starts automatically and no glance or trajectory watch runs (unlike a seed-try build
   chain, which runs an automatic commit series with its own per-chain glance and watch). The runner
   writes the file's record (including each auditor's counts) to
   `../plan-evidence/file-audits/records.json`. When the fix landed a commit
   in Repo Edu, the runner prints a direct-fix notice naming the commit, each applied finding's
   tier and title, that code changed with no plan and no audit has read it, and the
   `pnpm audit-round round-commits` command that audits it. A sound file or seed-only file prints
   no such notice. When the record holds seeds, the runner prints a seed notice naming each seed's
   tier, name and rating with the command that tries it.

Before the audit starts, the runner looks up stored seeds from other files' records whose `files`
field names the audited source and hands them to audit, vet and merge so cross-file redesigns are
stored once. A named re-read starts fresh without the file's own previous record so the new record
replaces old seeds once a redesign has shipped. A stopped file audit continues only when every
auditor finished its audit and kept its audit report on disk (keeping its saved lanes, finished
reports and any reusable merge report), and starts a new round otherwise. On a stopped parallel
round that already landed a fix commit, the runner instead refuses the rerun if a required report
(audit, merge, vet or rebuttal) is missing or the vet panel no longer matches the saved reviews.

## After a file audit

A file audit ends after its one round and the runner starts nothing more. A sound result needs no
step. A result with findings leaves up to three steps, and each is yours to start.

1. **Audit the fix.** When findings were fixed, the direct-fix notice names the commit, which no
   audit has read, and prints the command that audits it:

   ```bash
   pnpm audit-round round-commits <commit>
   ```

2. **Decide on each seed.** A finding that needs a plan changes no code and is stored as a seed.
   The seed notice names each seed. Run `pnpm audit-round file-audit print seeds` to see the
   scope and files of each open seed. You can then choose what to do with it.
   1. [Try it](#trying-seeds-before-opening-a-plan) by name or in a batch. Use
      [the pending list](#deciding-which-builds-to-keep) to choose a chain or pass.
   2. Open a plan from it in a chat in the plan checkout.
   3. Leave it stored.

   A kept chain marks its seed as fixed. When other commits fix a seed, such as a plan's steps, a
   hand commit or a commit audit's fix, [name them](#marking-a-seed-as-fixed) with
   `pnpm audit-round file-audit fixed <seed> <commit>...`. Until then the seed stays open.

3. **Read the next file.** `pnpm audit-round file-audit run next` takes the next due file.

A file audit that fixed one finding and stored one seed ends like this:

```text
File audit result: findings — packages/domain/src/validation.ts (1 finding fixed, 1 seed).
────────────────────────────────────────────────────────────────────────
Direct fix landed: packages/domain/src/validation.ts
Code changed in Repo Edu with no plan, and no audit has read this commit.
Commit: 3f2a1c
Applied findings:
1. [B] An empty roster passes validation
Audit this commit: pnpm audit-round round-commits 3f2a1c
────────────────────────────────────────────────────────────────────────
Seed stored: packages/domain/src/validation.ts
This finding needs a plan, so no code changed for it.
1. [B] validation-rule-owner (rare, medium harm)
   Try: pnpm audit-round file-audit build validation-rule-owner
Scope and files: pnpm audit-round file-audit print
Or open a plan from the seed in a chat in the plan checkout, or leave it stored.
```

## Choosing areas

Use `pnpm audit-round file-audit print areas` to see all IDs, including excluded areas and
areas with no files due. Every file has one primary area and can also belong to cover areas
that span several primary areas.

Both `run next` and `print next` take one `--area` value. Give an exact ID or end a prefix
with `*` to match every ID that starts with it. Quote the value so the shell leaves the `*`
alone. To preview ten files across all renderer areas, run

```sh
pnpm audit-round file-audit print next 10 --area 'pkg-renderer-*'
```

To skip areas on `run next` and `print next`, set `excludedAreas` inside `fileAudit` in
`tools/audit-round/settings.json`. The list uses the same IDs and prefixes as `--area`.
Use `["tool-audit-round"]` to skip the runner alone or `["tool-*"]` to skip all tools.
The default is `[]`.

A file is skipped if its primary area or any of its covers matches an exclusion, even if
`--area` selects it or an earlier audit stopped. You can still audit that file by name with
`file-audit run <source>`. If a value matches no area, the command lists the valid IDs.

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
- **Width order** applies by default and when `--area` matches several IDs. Each eligible file
  has one fixed place in its primary area, even if several covers match. Unrecorded files sort
  by place first and line count second, so primary areas take turns.
- **Depth order** applies when `--area` matches one ID. The runner ranks that area's files
  together. For a cover, it counts imports between eligible files across primary areas.
- **Continuing a stopped file audit:** among unrecorded files in scope, any file whose audit
  stopped early is placed first ahead of unstarted due files (marked `continuing` in `print next`),
  so `file-audit run next` takes it before opening a new file. A stopped named re-read keeps its
  earlier record, so rerun `file-audit run <source>` to return to it. Rerunning continues the
  stopped round only when every auditor finished its audit and kept its audit report on disk, and
  starts a new round on that file otherwise. On a stopped parallel round that already landed a fix
  commit, the runner instead refuses the rerun if a required report (audit, merge, vet or rebuttal)
  is missing or the vet panel no longer matches the saved reviews.

Each round title in `file-audit run next` gives the file's place in the call:

```text
File audit of packages/domain/src/validation.ts (file 2 of 5, round 1)
```

When a call finishes (or stops after completing earlier files), it prints one numbered entry per
completed file (repeating under its file each landed direct-fix commit with its `round-commits`
command and the names of its seeds), a count of its results and the run time with its average per
file:

```text
1. sound — packages/domain/src/types.ts
2. findings — packages/domain/src/validation.ts (1 finding fixed, 1 seed)
   Direct fix commit: 3f2a1c (no plan, not audited)
   Audit: pnpm audit-round round-commits 3f2a1c
   Seed: validation-rule-owner

2 files read: 1 sound, 1 with findings (1 finding fixed, 1 seed).
Run time 24:10 min, average 12:05 min per file.
```

Run one `file-audit run next` call at a time. Two calls at once take the same due files and repeat
each other's work.

## Trying seeds before opening a plan

A stored seed holds a fault, a name, a scope and its files, with no design. Before opening a plan
for a seed, you can run `pnpm audit-round file-audit build <seed>` to compare coders on it from the
same commit and inspect the result.

Only `build` and `keep` need a checkout called `repo-edu-tries` beside `repo-edu`. If it is
missing, both commands stop. The runner never creates it or pushes to GitHub.

1. **Copies and builds.** For a new try the runner fetches Repo Edu's current `HEAD` into
   `repo-edu-tries` as the start commit. Each entry in `fileAudit.seedTry.coders` gets its own
   branch `<seed>/try-<n>/build-<i>` at that commit, even if a coder appears twice. The runner
   installs each copy in a Git worktree beside Repo Edu called `repo-edu-try-<seed>-<i>`.
   All listed coders build in parallel under
   `.agents/skills/implement/references/seed-build.md` with the seed brief in place of a plan
   step. Each build lands one commit in its own copy. Its subject starts with
   `<seed>/try-<n>-build-<i>`. Its fixes and clean records add `-audit`. You can still tell
   which build a fix belongs to after `keep` copies it to Repo Edu.
2. **Parallel chains and per-chain watch.** Once a build lands, the runner starts a normal automatic
   commit series on that build commit inside the copy, running all chains side by side. Each chain
   uses the unchanged audit, vet, rebuttal, ruler, merge and fix workflows under
   `STOP-CONDITIONS.md`, taking its auditor list and vetter list from `fileAudit.seedTry`, borrowing
   `implementationAudit.ruler` for C or D contests, `implementationAudit.merger` when two or more
   parallel audit reports hold findings and `implementationAudit.watch` for its own trajectory
   watch, and using that chain's own coder as fixer. When two or more auditors from
   `fileAudit.seedTry.auditors` are due in a round, their audit, vet, rebuttal and ruler lanes run
   side by side inside the chain before chain merge and chain fix. After a settled fix, the runner
   checks whether a watch is due. It counts only that build's file-changing fixes at tier A, B or C.
   Three in one primary area trigger a watch on green, or two after amber or red. Clean audits skip
   this check. When due, a fresh read-only watch session reads that build's copy and chain history,
   saves `-9-watch.<tag>.md` beside the chain's round files in the try folder and records its grade
   on the fix-owning round-data entry without touching plan `watch.json`. Green and amber let the
   chain continue. A red grade pauses only that chain before the round limit with unfinished
   `red-watch` status, keeping its handoff and copy and printing the seed, coder number, watch path
   and named build command while sibling builds and chains finish. A red-only pause stops the try
   with exit code `0` (while a failure still exits `1`) without running the report or listing the
   try under `print pending`. The stopped-try summary names the paused chain's `keep` command. You
   can [keep any chain](#keeping-one-chain) of the stopped try as it stands. Unlike a build chain,
   `file-audit run` runs one round on a standing source file with no glance or watch.
3. **One try report.** When every chain has ended, the runner pairs its own phase counts (build
   status, rounds, kept findings per tier, added source and test lines and build and chain time)
   with one fresh read-only report session on `fileAudit.seedTry.auditors[0]` under
   `tools/audit-round/references/seed-try-report.md`. That session stays completely separate from
   the builds and rounds and reports six fixed parts: the seed's steps, one shared list of parts of
   the fault (after the build and at the end), whether each kept tier A or B finding was left open
   or introduced, product choices beyond the seed, places beyond the seed's scope and added or
   changed test cases classified into five kinds (`Behaviour`, `Guard`, `Literal`,
   `Fixture update`, `Weak`) plus untested fixed parts. The runner writes `report.md` beside
   `try.json`, prints the report and recommends nothing.
4. **Continue or start fresh.** Use the named `build` command on the `Rerun:` line after a
   stop, even if an error skipped the summary. It continues only unfinished builds, chains
   or the report session in the same folder. A chain paused by a red watch keeps its fixes
   and starts the next round. After a try finishes or you keep a chain,
   running the command again removes the old copies and starts a new try from Repo Edu's
   current `HEAD`. All earlier reports and archived commits stay in place. If setup fails before the
   first save of `try.json`, the runner frees the new names so you can try again.

### Keeping builds on GitHub

Push only `main` in `repo-edu-tries`. Its files still show just the README. Its history
includes every archived build, even the ones you leave out of Repo Edu.

1. **Once.** Create an empty GitHub repository for `repo-edu-tries`. Add it as the remote
   in GitKraken.
2. **When to push.** After a report or an early `keep`, look for the archive commit ID in
   the closing lines. Push `main` in GitKraken. A fresh clone beside `repo-edu` then includes
   the original commits under the IDs in the [report folder](#files-and-records).
3. **What stays local.** A try that can still continue stays on local build branches.
   Pushing `main` leaves it out, even if you never resume it. A failed report leaves it
   open too. If an early `keep` cannot open `repo-edu-tries`, it tells you the try is still
   local. Restore access and repeat the same `keep`. The archive includes only commits.
   Removing a working folder discards loose files.

### Comparing builds in GitKraken

1. Find `<seed>/try-<n>:` on `main`. Its message gives the shared start and lists each
   build with its coder and last commit ID. A build that made no commit is marked as empty.
2. Follow the first parent for earlier tries. Follow another parent to open a build or
   search for its ID. A final clean audit can be the last commit.
3. Select the shared start and the last commit of one build to see its changes. Repeat
   with the same start for the other build. Select both last commits to compare them directly.

### If archiving or removal stops

1. **Build branch missing a commit.** A branch that moved between rounds can lack an earlier
   fix. A stopped build or audit can also leave a commit in its working folder before the
   runner saves the ID. Preserve any newer work while restoring the reported commit to the
   named branch in `repo-edu-tries`. If the working folder left that branch, switch it back.
   Repeat the command that stopped.
2. **Archive status unknown.** Restore access to `repo-edu-tries` and its `main` branch.
   Repeat the command on the `Rerun:` line. Switching from `keep` to `build` could start
   a new try and replace the one you meant to keep.
3. **Report saved, archive missing.** Run `pnpm audit-round file-audit build <seed>` by
   name, even if a batch stopped. It finishes the archive and returns. A `keep` can also
   finish that archive before applying your choice.
4. **Kept IDs saved.** Repeat the same `keep` after fixing the reported problem. It finishes
   archiving or removal without applying the commits again. A new try also finishes this work
   before reusing the folders. A branch that moved after archiving stays local. Preserve its
   newer work before restoring the branch to the archived ID.
5. **Commits landed but their IDs were not saved.** Use the listed IDs to find the picked
   commits in Repo Edu. If Git could not read them or the count was wrong, inspect the range
   the runner gives. Remove only the picked commits. Leave all other work in place. Repeat
   the same `keep` once the record can be saved. For a stopped try, do this before running
   `build` or it will continue the try.
6. **Try name already on `main`.** Bring `plan-evidence` up to date before starting a new try.
   An older checkout can give a new try a number already in the archive.

### Trying several seeds

Run `pnpm audit-round file-audit build next 3` to try up to three seeds. Omit the count for
one. The word `next` is reserved. The runner continues unfinished tries first, then takes
untried seeds. Within each group it follows `print seeds` order.
It skips fixed seeds and completed tries, including
those awaiting a decision and those you passed on. Name the seed to start another try.

After each report the runner checks which seed is due next, so a seed fixed during the batch
can drop out. A failure, an interruption, an unanswered ruling or a red watch stops the batch.
Run the batch command again to continue with the unfinished work.
The count applies to each call. Run one batch at a time so two calls cannot take the same seed.

### Deciding which builds to keep

Every `build` and `keep` ends with the full list of pending decisions across seeds.
Only the current try of each seed can appear here or be kept or passed.
Run `pnpm audit-round file-audit print pending` to see the list again. It lists completed
tries oldest first by start time. Each entry gives the report path and a `keep` command per
coder using the build number, so repeated coders are easy to tell apart.

Use `pnpm audit-round file-audit pass <seed>` when you want none of the builds. This records
your decision for this try and removes its reminder. The seed stays open in `print seeds`.
You can still keep a chain by name until you start a new try of the seed.
Marking a seed [fixed by other commits](#marking-a-seed-as-fixed) also ends reminders.

### Keeping one chain

Nothing of a try lands in Repo Edu until you choose a chain with:

```bash
pnpm audit-round file-audit keep <seed> <coder>
```

`<coder>` selects one chain by assistant name (`gemini`, `claude`, `codex`), capability
tag (`gbx`, `abx` or a partial tag), configured model, resolved release, full coder label or
1-based build number (use the build number when `fileAudit.seedTry.coders` lists a coder twice).

- The chain's build must have landed and the try must have stopped. While a `build` run still
  works on the try, `keep` refuses, because it removes the copies that run works in.
- The chain does not need to have finished its rounds. You can keep a chain that was interrupted,
  that failed, that waits for a ruling or that paused on a red watch. It lands the build and the
  fixes it has. No audit has read its last fix, and no try report compares the builds. A red
  watch asks you to stop adding rounds, so keeping never requires more of them.
- The runner fetches the chosen build and every recorded fix together from `repo-edu-tries`.
  It uses each commit's full ID, so a clone with just `main` works. An early keep includes
  fixes already saved by an audit round even if the try stopped before updating `try.json`.
  If the runner cannot read or fetch the commits, nothing lands in Repo Edu.
  The runner applies the build and its fixes in order with `git cherry-pick`, keeping their
  exact messages. No build branch enters Repo Edu.
- If Git refuses a commit, the runner prints Git's message and leaves the try's copies and
  record untouched. It undoes earlier picks while keeping your staged and unstaged changes.
  If Git cannot undo the picks, the runner warns that the Repo Edu checkout may have changed.
  Earlier commits may still be on your branch.
- Only the chosen build and recorded fixes land in Repo Edu. The copies can have new IDs.
  The archive keeps all original commits, including clean audits and other builds.
- Once the runner saves the new IDs in `try.json`, it finishes the archive for an early keep. It
  moves remaining handoffs into the try folder and removes the working folders before retiring the
  local build branches. See [If archiving or removal stops](#if-archiving-or-removal-stops).
- `keep` starts no assistant, runs no check of its own and starts no extra audit. If you keep no
  chain, the seed stays open for a plan or a later try.

## Marking a seed as fixed

A kept chain is the only fix the runner sees by itself. A seed fixed another way stays `not tried`
in `file-audit print` until you name the commits that fixed it:

```bash
pnpm audit-round file-audit fixed <seed> <commit>...
```

- `<seed>` is the seed's name as `file-audit print` shows it. An unknown name is refused.
- Each `<commit>` must name a commit in Repo Edu, by any form Git resolves, such as a short ID.
  The runner stores the full commit IDs in the seed's record and prints each commit's short ID
  and subject. A commit that Repo Edu does not hold is refused and nothing changes.
- Running the command again on the same seed replaces the list. Use that to correct a wrong mark.
- The seed stays in its file's record and in the area counts, as a kept build does. Audits of the
  other files it names still receive it, `file-audit build` can still try it and a named re-read
  of its file with `file-audit run <source>` still replaces the record.
- The command starts no assistant and runs no checks.

## Reading seeds and counts

Run `pnpm audit-round file-audit print seeds` to see just the open seeds. A seed stays open
until you keep a build or mark it fixed. Add `--all` to include fixed seeds. Both views keep the
full report's seed details and order, with a count of how many matching seeds you see.

For example, `pnpm audit-round file-audit print seeds 5` shows up to five open seeds. Tier A
comes first. Within each tier, ordinary findings come first, followed by rarer ones in order
of increasing rarity. Ties go by seed name.
With `--all`, the same limit applies across open and fixed seeds together.

`pnpm audit-round file-audit print` reads `../plan-evidence/file-audits/records.json`, the round
data for sources with seeds and each seed's current `try.json`. Earlier tries stay out of the
figures so each seed counts once. The command starts no assistant and skips the import graph.

1. **Seeds:** every stored seed once, sorted by tier and rarity, with its name, tier, rarity (and
   harm when non-ordinary), state (untried, unfinished, awaiting a keep decision, passed,
   fixed by a kept build or fixed by commits named with `file-audit fixed`, which wins over a
   try's state), finding title (when recorded in the source's round data), scope, every file it
   names, its round-files folder path and its contributing report pointers (merge, audit, vet and
   rebuttal filenames with finding numbers), so you can pass over rare ones, try a seed, open its
   reports directly or open a plan from seeds that share an owner.
2. **Per primary area:** counts of files read, sound files, findings fixed and seeds per primary
   area so you can see where to zoom in with `--area`. A seed counts once for every distinct primary
   area its files name, even if that area has zero read files yet. Fixed seeds stay in the file's
   record and area counts because the seed marks a place that needed a redesign. Cover areas have
   no rows here; pick a cover area from the seeds when one concern spans several primary areas.
3. **Total:** one closing line counting total files read, sound files, findings fixed and each seed
   once, split into open seeds and fixed seeds (fixed by a kept build or marked with
   `file-audit fixed`), as in `3 seeds (1 open, 2 fixed)`.
4. **Per auditor:** one row per auditor summed across all recorded files (a named re-read replaces
   its file's record, so each file counts once). Each row shows audits run, compared audits
   (`Compared`, counting multi-auditor rounds), findings reported, findings kept as a fix, kept as
   a seed and dropped by review or ruling per tier (`A/B/C/D`), kept faults found alone, shared
   with another auditor and missed that another auditor found, plan-answer disagreements split by
   the auditor's answer and the outcome taken by the user (`plan->seed`, `plan->fix`,
   `no-plan->fix`, `no-plan->seed`, read from the fix's checked result) and total/average audit
   minutes. Comparison columns cover only compared audits. On single-auditor rounds only reported,
   per-tier outcomes and audit minutes are counted, so `Compared` is `0` and comparison columns
   show `—` when an auditor has no multi-auditor rounds. The table recommends nothing, and file
   audits stay out of `pnpm audit-round models`.
   When two distinct auditors ran two-auditor rounds and found at least one kept fault together, a
   line below the table prints the capture-recapture estimate of faults missed by both
   (`(kept1 * kept2) / shared` estimated total minus faults found), noting that it assumes
   independent misses and is a floor if both models share misses.
5. **Tries** shows each seed's current report or the counts so far for an unfinished try.
   The reports appear in seed name order.
6. **Per coder** compares current tries in one table with one row per coder
   (builds started and finished, chains kept, rounds per chain, findings kept per tier, parts fixed
   of parts found after the build and at the end, product choices, test cases by kind and average
   minutes per build and per chain), with no rank or recommendation. Tries stay out of
   `pnpm audit-round models`.

## Files and records

Each source file's round files and `<file-label>-rounds.json` live directly in
`../plan-evidence/file-audits/<source path>/`, never in `../plan-evidence/active/`. The shared
record file `../plan-evidence/file-audits/records.json` sits beside the source folders.

Open `../plan-evidence/file-audits/tries/<seed>/try-<n>/` for one try. Numbers start at 1 for
each seed. The current try is the highest numbered folder with a `try.json` file. Each folder
keeps its record, report (`report.md`), build transcripts and logs, round files, watches and
round data. A chain's handoff sits in `../plan-evidence/active/` while the chain runs or is
paused on a red watch so the next audit can read it. It moves to the try folder when the
chain ends or another chain of the try is kept. Worktree copies (`../repo-edu-try-<seed>-<i>`)
stay beside Repo Edu until `keep` or a new try of the seed removes them. See
[Find round outputs](/repo-edu/tooling/find-round-outputs/#file-audit-outputs) and
[Recover a run](/repo-edu/tooling/recover-run/).
