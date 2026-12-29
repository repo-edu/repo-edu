# Targets and round files

## Plan targets

`target.ts`, `default-target.ts` and `plan-steps.ts` resolve plan targets. The
[plan grammar](../../../.agents/references/plan-grammar.md#implementation-plan-step) owns the
parsed step form.

### Arguments

`round` takes an optional plan stem followed by its scope. `planTargetRequest` reads these
arguments. Every stem names a plan, including a stem that looks like a commit ID.

- A plan's scope is the word `plan` for its planning round, or step scopes in audit order. Each
  step scope is a step or an increasing range, and scopes are separated by commas or spaces under
  the shared entry splitter.
- `planningScope` is the one spelling of the word `plan`. It stands alone, because a planning
  round and a step series share nothing a list could sequence.
- Plan arguments drop `.md` and `-widen` and refuse paths with a stem example.
- `resolvePlan` accepts the active artifact in the active folder and reports an archived plan as
  unavailable for audit.
- `requiredActivePlan` accepts only the active artifact. It keeps path validation common, while
  `close`, `settle`, `ready` and `implement` supply their own reason when no active plan exists.

### No target

With no target, the runner selects the active artifact whose stem commit is newest across both
repos, and it skips plans without an active artifact. `stemCommits` merges the two histories by
date only for that choice. Options without a target take `defaultTarget`. `defaultPlan` applies
the same plan rule alone for the [plan](commands.md#plan) command and a `close` given no stem.

### A bare plan name

`default-target.ts` owns the round a plan argument or no target selects, so the plan's history
rather than a typed word decides between planning and implementation. It reads both histories. It
resolves the active plan before reading its step list, so a missing plan says so, and it supplies
the absolute plan path before any assistant starts.

The plan's first implementation-step list and joined stem history decide what a bare plan name
means:

- Before any step lands, it selects a planning audit, without reading the step list.
- After every listed share lands and each hosting repo's newest `implemented` marker is newer than
  its newest hosted step, it reads the fixed `Audit ranges:` sentence in **Execution and audits**.
  It selects each listed range in order and then the full range from step 1 through the last
  listed step. A sentence listing only the full range selects it once.
- Otherwise resolution stops and names the pending steps by repo and every missing or stale
  marker. The user may name a concrete step or range to audit before whole-plan completion.

After the first step lands, `plan-steps.ts` supplies the steps, hosts and audit ranges. Loose
subject reads find the hosted steps and newest marker in each repo's own Git order.

### Scopes

- The scope word `plan`, as in `pnpm audit-round round <stem> plan`, selects the planning audit
  whatever has landed. It is read before the landed-step check, so it reads neither history nor
  the step list. It continues the plan's `-plan-audit` round series and data file, so the round
  lands the ordinary `plan-audit` record. The **Ready marker** section of
  `../plan/.agents/references/lifecycle.md` explains when to use it.
- A concrete step scope selects an implementation audit and is refused before any step lands.
  Before starting its audit, the runner reads the step list to check the scope and find its hosts.
- A list of step scopes, as in `pnpm audit-round round <stem> 2,3-5,6-7`, selects one
  implementation audit per scope and runs an automatic series on each in list order, as typed.
  `resolveTargets` returns that ordered list, one target per scope, so every round still runs on
  one scope and keeps that scope's files, records and round data. The completed bare name uses
  the same path for the plan's listed ranges and its final full range.

### Where a range list starts

A finished implementation-audit record skips no range. A rerun after a stop that needs the user
goes on at the range where the run stopped (or the next range after a requested stop between
ranges).

- For each listed range, the rule checks the newest claimed implementation round in the round
  folder, as `roundRun` reads it. When that round has no stored entry, the range holds no stop
  (a killed runner leaves a claim and no entry).
- Otherwise the range's newest round is its newest implementation round or the newest chained
  planning round whose `openedSeriesScope` matches its step range, whichever started later.
- That newest round marks a stop when any of four conditions holds:
  1. It stopped early (`failed`, `interrupted` or `awaiting-ruling`), as `stoppedEarly` in
     `round-data.ts` reads it.
  2. It is an implementation round that finished in an automatic series (holding a stored `pool` on
     one of its lanes or its merge entry) and holds no series answer (`answer` is null), covering a
     red watch, a plan phase change or a withheld or unfinished chained deferral round after that
     round.
  3. It is the chained planning round that opened the range's series (`openedSeriesScope`),
     covering a chained round that stopped or was followed by a stop-after-round request before the
     range's first audit.
  4. It is a finished implementation round carrying a `requestedStop` mark written by
     `RoundOutput.recordRequestedStop` when a stop-after-round request ended a range run:
     - `in-range` starts the list at that range. It is written when the range's series had another
       round due or when `run` stopped before close after the full range reached the round maximum
       with auditors still due.
     - `after-range` starts the list at the next range, provided that next range exists and has no
       stored implementation round or opening chained planning round (`openedSeriesScope`) that
       started after the marked round. It is written when the range's series ended on `stop` or the
       round maximum and a later scope was due.
- Stopping before close after the full range ended on `stop` writes no mark, because
  `fullRangeSettled` in `lifecycle-stage.ts` already sends the rerun of `run` straight to close
  while the full range stays settled under [The run](commands.md#the-run).
- Of several ranges holding a stop, the list starts at the range pointed to by the stopping round
  that started last. With no such range the list starts at its first range.
- The read takes the plan's implementation and planning round data once through
  `readPlanRoundData` and reads no commit.
- The ranges before the start range are not audited again, because a restart does not redo finished
  work. An earlier range is not read again after a later range's fix changed its code. The full
  range that ends the list still reads every step's current code before the close.

### The step list

`plan-steps.ts` reads the first ordered list below the depth-2 `Implementation plan` heading. It
requires each item to open with a bold title and one closed host sentence, then returns the steps
and their hosting repos in list order. It also reads the `Audit ranges:` sentence under the
depth-3 `Execution and audits` subsection and requires its scopes to tile the listed steps in
order.

### A planning round needs a committed plan

A new planning round is refused when `HEAD` of the plan checkout does not hold the plan file.
`lifecycle.ts` owns the check. `round` and the run's widening and detailing stages refuse before
any assistant starts, and the refusal names the missing `init` commit.

The audit report names the judged commit, and the fix lands the round's record after the plan's
`init`. Without the refusal, a plan no commit holds passes the audit, the vet and the rebuttal,
and the round then stalls in its fix on a ruling about the missing `init`.

## Commit targets

`round-commits` requires commit references. `commitTargetRequest` groups them by repository. Bare
references before the first `plan@` reference form the Repo Edu group, and that reference and every
reference after it form the plan group. Each request group keeps its repository and its references
as typed. `resolveTargets` returns a commit target as a list of one.

`default-target.ts` resolves the references:

- It captures each request group's starting HEAD once, before round files are allocated.
- It resolves every typed reference against that head, refuses a reference that names no commit
  and admits only an increasing inclusive range.
- It adds the ordered exact full commit set and the resolved short references the filename uses.
- Groups, references and endpoints resolve one at a time in typed order, so a refusal names the
  first bad reference and leaves no Git read running in a checkout.

The original exact groups own the label, under [Names](#names). Each audit phase group carries
those original commits beside its advancing exact set. Before each later round of a commit series,
`command.ts` builds each exact set from the original commits and the earlier landed fixes and
advances each repository head, while the label stays the original one. A clean record joins no set:
it changes no file, so the next auditor has nothing to read in it. The round data still keeps it
among its round's landed commits.

## File targets

`file-target.ts` owns the file target (`FileTarget`), its file-audit label, its evidence folder and
its committed-file gate.

- `resolveFileTarget` checks the source path through `splitSource` (a Repo Edu-relative path inside
  `apps/`, `packages/` or `tools/`), then runs `requireCommittedFile`.
- `requireCommittedFile` refuses a source file that differs from Repo Edu `HEAD` (untracked, staged
  or unstaged edits), using `uncommittedStates` from `lifecycle.ts`. Uncommitted changes in other
  files do not block the audit. A new file round checks this gate again right before its audit
  phase starts.
- `fileAuditLabel` builds `file-<percent-encoded-file-name>-<hash5>`, where `<hash5>` is the first
  five hexadecimal characters of the SHA-256 of the Repo Edu-relative source path.
- `fileAuditRecordsPath` names `plan-evidence/file-audits/records.json`, the shared record file
  sitting beside the per-source folders.
- [file-audit](commands.md#file-audit) owns the CLI command, due list (`file-audit-due.ts`),
  running stage (`file-audit-output.ts`) and print forms.

## Round files

`round-paths.ts` owns every round filename and order number. It also names the step transcript,
log and ruling and the close log. Round files live in the round folder.
Plans and their briefs stay in the plan checkout's `active/` folder; no code needs a plan and a
round file in one folder. The runner supplies every phase path. The evidence checkout is a Git
repository, and [Report lifecycle](#report-lifecycle) says when the runner commits it.

### Names

Round files use `<target>-<round>-<order>-<kind>.<tag>.<ext>`. Markdown documents use `.md`; the
transcript's log uses `.log`. Filenames carry no timestamp; each header records the round's start
time.

| Order | Kind | Files |
| --- | --- | --- |
| 0 | claim | Empty number reservation, no tag |
| 0 | settle, reopen | Empty plan phase-change markers, no tag |
| 1 | round | Transcript and log |
| 2 | audit | Audit report |
| 3 | vet | Vet report, one per vetter of the panel |
| 4 | rebut | Rebuttal report |
| 5 | merge | Merge report (when two or more reports hold findings) |
| 6 | rule | Ruler report |
| 7 | ruling | Ruling |
| 8 | glance | Reserved, no report |
| 9 | watch | Watch |

Skipped phases leave gaps.

**Targets.**

- A plan audit target ends in `-plan-audit`. An implementation audit target ends in
  `-impl-audit-<a>..<b>`, with step and round numbers padded to at least two digits. A single step
  repeats its endpoint.
- Both targets use the commit role of their records, as step files use `impl-<n>`, so a sorted file
  list keeps a plan's step files, implementation audits and plan audits in three separate groups.
- A commit target opens with the fixed word `commit-`, so every commit audit sits together in a
  sorted file list as plan targets do under their stem.
- Each commit group's original ordered exact set owns its label: one commit uses its six-character
  ID and a longer set uses `<oldest>..<newest>`. The resolved set, never the typed spelling, names
  the file, so a range and its forward or reversed full list keep one label and round sequence.
  Group labels join with `+` in repository order.
- Later rounds of a commit series keep the original label, while the audit report's target names
  the advancing exact set.
- Outside a seed try, the same label opens every record the series lands. A try chain keeps
  the label for its evidence but opens its [records](rounds.md#after-the-fix) with
  `<seed>/try-<n>-build-<i>-audit` so they stay recognisable after `keep`.
- A file target uses `fileAuditLabel`, opening with `file-` followed by the percent-encoded
  filename and five hash characters, as `file-roster.ts-58b58`. That file-audit label opens every
  Repo Edu fix commit a file round lands.

**Tags.**

- The claim, settle and reopen marker files, handoff,
  step transcript and log and a [split call's log](commands.md#split) omit the tag. The plan
  doctrine owns the handoff's six-character commit name.
- Later phases preserve the audit report's target and round. Their tag names their own writer
  under Repo Edu's **Commit Capability Tag**, not the audit report's auditor.
- On a single-auditor round, the transcript and its log use the auditor tag; on a multi-auditor
  round, the shared transcript and log omit the tag (`-1-round.md` and `-1-round.log`).
- The runner resolves every file-writing phase's tag before opening output.

**One plan's files.** `planRoundFile` says whether a file in the round folder belongs to one plan: a
claim, marker or phase file (including multi-lane tagless transcripts and logs, indexed audit, vet,
rebuttal and ruler reports and merge reports) of its plan or implementation audits, a step
transcript, log or ruling, a close log, a handoff, a yield report, a plan init call log or saved
independent design (`<stem>-init-<call>.log` and `<stem>-init-<call>-design-<n>.<tag>.md`) or a
contributing chat's requirements or original-statements file (`<stem>.requirements.<chat>.md` and
`<stem>.statements.<chat>.md`, where `<chat>` is lowercase letters and digits only). Matching the
complete suffix keeps files of a longer stem with their own plan. Yield reports match the four
number and style pairs under **Saved reports** in
`../plan/home/agents/skills/yield/references/workflow.md`.
The close archives the plan's round data separately beside the plan.

**Plan init files.** Each init stage, standalone or under `run`, claims the next two-digit call
number in `plan-evidence/active/` by creating `<stem>-init-<call>.log` exclusively (reading existing
`<stem>-init-<call>.log` and `<stem>-init-<call>-design-<n>.<tag>.md` files so numbers never
collide) and saves each finished designer's four-question Markdown design together once all
designers have ended as `<stem>-init-<call>-design-<n>.<tag>.md` (where `<n>` is the designer's
1-based position in `planDesign.designers` and `<tag>` is its reported capability tag). Designs from
earlier calls stay in `plan-evidence/active/` as evidence only; the picker receives only its own
call's designs. All requirements files, original-statements files, init logs and saved designs stay
in `plan-evidence/active/` until loop-close moves them to `plan-evidence/archive/<stem>/`.

**Multi-auditor rounds.** On any multi-auditor round (plan, commit or file), the shared transcript
and log omit the tag (`-1-round.md` and `-1-round.log`), each auditor's report files carry its
1-based position in the round's auditor list (`-2-audit-<i>.<tag>.md`, `-3-vet-<i>.<vetTag>.md`,
`-4-rebut-<i>.<tag>.md` and, on plan and commit rounds, `-6-rule-<i>.<rulerTag>.md`), an optional
merge writes `-5-merge.<mergeTag>.md`, any fix ruling writes `-7-ruling.<fixTag>.md` and any plan
or seed-try build-chain watch writes `-9-watch.<watchTag>.md`.

**File audits.** Each source file's file-round files and round data live directly in
`plan-evidence/file-audits/<source path>/`, which `fileAuditFolder` names, never in the round folder
`active/`. On a single-auditor file round, the folder holds the standard unindexed phase files
(`-0-claim.md`, `-1-round.<tag>.md`/`.log`, `-2-audit.<tag>.md`, `-3-vet.<vetTag>.md`,
`-4-rebut.<tag>.md`, `-7-ruling.<fixTag>.md`) and `<file-label>-rounds.json`. On a multi-auditor
file round, the shared transcript and log omit the tag (`-1-round.md` and `-1-round.log`), each
report's audit, vet and rebuttal files carry the auditor's 1-based position in `fileAudit.auditors`
(`-2-audit-<i>.<tag>.md`, `-3-vet-<i>.<vetTag>.md`, `-4-rebut-<i>.<tag>.md`), an optional merge
writes `-5-merge.<mergeTag>.md` and any fix ruling writes `-7-ruling.<fixTag>.md`.
`plan-evidence/file-audits/records.json`, which `fileAuditRecordsPath` names, sits beside the source
folders and holds one checked file-audit record per read source path, sorted by path and replaced
atomically by rename. Each entry keeps `result` (`sound` or `findings`), audited `head`, `lines`,
`fixedFindings`, landed Repo Edu `commits`, kept `seeds` (`name`, `scope`, `files`, `tier`,
`rarity`, optional `harm` and optional `fixedBy`, the full IDs of the Repo Edu commits that
`file-audit fixed` named as the seed's fix) and `auditors`, one per-auditor count entry per listed
auditor slot of that round (`assistant`, `model`, `effort`, findings `reported`, per-tier `keptFix`,
`keptSeed` and `dropped` counts, audit duration in `milliseconds` and, on rounds with two or more
auditors, `comparison` holding kept faults found `alone`, `shared` and `missed` plus
`planDisagreements` split by this auditor's plan answer and the outcome taken by the user:
`planTakenSeed`, `planTakenFix`, `noPlanTakenFix` and `noPlanTakenSeed`, read from the fix's checked
result). Single-auditor records omit `comparison` because cross-auditor measuring is off. A `sound`
record has no fixed findings, commits, seeds or kept auditor faults. A file audit writes or replaces
its record only when its round finishes; a stopped file audit writes none. `file-audit fixed`
rewrites one stored seed's `fixedBy` list and leaves the rest of the record as it was.

**Seed tries.** Each seed try keeps its files in
`plan-evidence/file-audits/tries/<seed>/try-<n>/`. In `seed-try-records.ts`, `seedTryFolder`
names that folder and `readCurrentSeedTry` finds the highest number with a `try.json` file.
Numbering starts at 1 for each seed. A new try takes the next number. A folder left without
a record by a failed first write takes no number and cannot hide an earlier try.
Continuing a try uses its existing folder. Earlier tries keep all their files.

The folder holds the checked try record `try.json` (start commit, seed snapshot,
per-chain build and series state including `red-watch` pause state with `watchFile`, runner phase
counts, stored report results, report-session metadata and any `passed` status or `keptCommits`),
the rendered report `report.md`, `report.log`, each build's `build-<n>.md`, `build-<n>.log` and
`build-<n>-ruling.<tag>.md` and each chain's runner-written `commit-` round files (including any due
`-9-watch.<tag>.md` documents) and `<commit-label>-rounds.json`. A chain's handoff
(`<label>-handoff.<sha>.md`) sits in `active/` while the chain runs or is paused on a red watch so
the next audit can read it. `moveSeriesHandoffs` moves it to the try folder when the chain
ends or another chain of the try is kept. Unkept try round data never enters
`active/` or `commits/`, so `replay` and `models` ignore it.

The matching code starts on `<seed>/try-<n>/build-<i>` in `repo-edu-tries`. The try number
comes from the folder and the build number from the coder's position. Its worktree
`repo-edu-try-<seed>-<i>` sits beside Repo Edu until `file-audit keep` or a new try removes
it and the branch. The [archive entry](commands.md#archiving-a-seed-try) on `main` keeps
the original commits that the reports cite.

**Split designs.** Each source file's split files live directly in
`plan-evidence/splits/<source path>/`, which `splitFolder` names, never in the round folder
`active/`. That folder holds its numbered designs, pick reports, writer record and call logs.
Designers share one number sequence per source. The next number follows the highest saved design
filename. A design call and a pick each take their numbers when they save, under the split lock.
Each `design-<n>.<tag>.md` has at least two digits. A new design from the picker takes the next
number. An unchanged design keeps its name and text. `pick-<n>.<tag>.md` holds a pick report. Its
number is one higher than the highest saved report number for the source, or 1 for the first report.
Report numbers and design numbers count separately. Each report lists the designs it judged and
gives the number of any new design from the picker. `designs.json` records each writer and each
designer's position and density. The runner replaces this record by rename so an interrupted write
preserves earlier entries. `plan-evidence/splits/records.json`, which `splitRecordsPath` names, sits
beside the source folders and holds one split record per judged source path, sorted by path. Each
entry keeps `result` (`made`, `fine`, `blocked` or `checks-failed`), `lines` and `message`, the
same message the call's split result gives. A `blocked` entry also keeps `cure` (`lift`, `plan` or
`tool`). Every split call that ends with one
of those four results updates the file under the split lock and replaces it by rename; `made`
records the committed source and each move target at their post-check on-disk line counts.
A [plan close](commands.md#close) can record `fine` for a blocker the shipped redesign resolved.
Its message gives the plan's decision and the implementation commit.

**Split call logs.** Each split call keeps its own log, `call-<n>-<form>.log`, in the source's
folder. A round's log and a step's log also hold one run, and two calls on one source at the same
time would mix their lines in a shared file. `<form>` is the call's subcommand word: `run`,
`design`, `pick`, `try` or `apply`. `<n>` has at least two digits. It is one higher than the highest
call log number in the folder when the call starts, so a sorted listing shows the source's calls in
order. The name carries no tag, because a run has several writers and an apply or a try has none.

`claimCallLog` creates the empty log exclusively before the run opens it. A name that another call
took meanwhile sends the call to the next number. Two calls of different forms that start at the
same moment can share a number, and the form keeps their names apart. The call takes its number
outside the split lock, because a trial holds that lock for minutes and a waiting call logs its
wait. A rerun after a failure is a new call with a new log, because a split session never resumes.

**Files under a label.** `seriesFile` matches a commit series' claim, phase files, handoff
and round data. It reads each name past the full label so a neighbouring label never matches.
`seriesArchiveFolder` names the folder under `commits/` of the evidence checkout.

### Numbers and claims

`round-paths.ts` scans the round folder for the next target-wide number. Round data does not
participate in numbered allocation. `newestRound` names the target's newest round, the highest
number a claim or phase file carries, because only that round may be continued. A marker file is
no round.

`roundRun` in `output-runs.ts` gives every single-auditor round its number and files, including
chained rounds, and `multiFileRoundRun` in `file-audit-round.ts` gives every parallel round its
number and files.

- A new round validates all file-writing phase tags before `run-files.ts` exclusively creates the
  tagless claim, then opens the transcript and log. The claim remains after success or failure,
  and a conflict stops without retrying.
- A continued round claims nothing, under [Stopped rounds](#stopped-rounds).

### Titles

A round's title opens with its kind and scope, such as `Plan audit of <plan>`,
`Implementation audit of <plan>, steps 1-6` or `File audit of <source>`.

- The title ends with the round's file number in brackets, as `(round 2)`, because the round's
  files, its round data and `disprove` are keyed by that number.
- A planning title first counts the round from the plan's latest settle or reopen marker file, as
  `(detailing round 3, file round 6)`. The marker file took a number of its own, so the file
  number alone does not say how far the current phase is. Before the first marker file both
  numbers are equal.
- A continued round's title counts from the latest marker before it.
- When an implementation audit series opens a planning round, the line below the title names the
  series' step or range and the number of deferred plan corrections the round will review. This
  explains why the series is running a plan audit.

### Round data

`round-data.ts` and `round-data-files.ts` own `<stem>-plan-rounds.json`, `<stem>-impl-rounds.json`,
`<commit-label>-rounds.json` and `<file-label>-rounds.json`. They own the checked JSON schemas, the
atomic single-entry (`writeRoundData`) and multi-entry (`writeRoundEntries`) writers, the writer for
later rulings, the grouped-round boundary (`groupRoundEntries`), the merged-number finding lookup
for later rulings (`resolveStoredRoundFinding` and `selectLaterRulingTargets`) and every round-data
reader (`planRoundDataFolder`, `readPlanRoundData`, `readAllPlanRoundData`, `readSeriesRoundData`,
`readAllCommitRoundData`, `readFileAuditRoundData` and `readStoredRound`). Every read export returns
grouped `StoredRound` objects rather than raw flat entry lists, with ordered `lanes`, a tagged
`merge` state (`none`, `failed` when `reports.merge === false` or `finished` when
`reports.merge === true`) and whole-round derived views (`status`, `effectiveFindings`, `answer`,
`landedCommits`, `allPhases` and planning `settlingLines`). These are machine artifacts and are
never edited by hand.

**Files.**

- Each file is a checked object whose `rounds` list holds time-ordered report entries (each with
  optional 1-based `auditorIndex` on multi-auditor rounds) and optional merge entries
  (`entryKind: "merge"`), keyed by target and round number. Planning, implementation and commit
  merge entries carry `merge`, `fix`, `watch` and `judge` phases; commit merge entries leave
  commit `auditedCommitGroup[]` on report entries so `groups` holds only `MergedGroup[]`.
  `writeRoundEntries` atomically replaces all entries sharing
  `(target, round)` across all four round-data file kinds while preserving any `disproved` list on
  plan and implementation files; `writeRoundData` accepts only unindexed single-auditor report
  entries and delegates to it.
- Plan files also hold the user's later rulings in a `disproved` list. Series and file-audit files
  have none.
- A round on an active plan updates its file in the round folder, and loop-close moves the files
  beside the archived plan. Closed-plan data remains archive evidence.
- A commit series' file stays beside its round files and moves with them under
  [The series move](#the-series-move). The replay reads it in either place. Plan
  readers and the model read-out ignore it.
- A file audit's file stays beside its round files in `plan-evidence/file-audits/<source path>/`.
  Plan readers and the model read-out ignore it.

**A round entry** records:

- its state, resolved scope, landed commits and any series answer (an ending string or, for new
  automatic continuations, the next round's listed auditors in list order);
- its settings, with the round's `vetters` panel, the chosen auditor and its source, and the
  selection its audit launched on. The settings may hold the ruler's selection; entries written
  before the ruler existed carry none;
- each phase's measurements, including milliseconds, peak context and compactions, with the model
  and effort the tool reported and the launched selection the settings named. A vetter's vet phase
  entry also carries the vetter's tag, which links its reviews to its model and effort;
- its finding review and outcome data;
- which report results were stored, including each vetter's result separately;
- for a new automatic round, the ordered resolved auditor list used for its series answer;
- for a planning entry, the required `settling` field. It keeps the widening round's settling
  recommendation as it stands when the round ends. It comes from the fix result, or from the
  audit result on the direct clean route. Detailing entries use `""`;
- for a planning or implementation report entry, earlier single-lane or parallel entries may hold
  the optional `auditedHeads` and `planHash` keys; the schemas retain them so stored entries stay
  readable, and nothing reads or writes them;
- for a commit entry, its original groups, advancing groups and judged repos. Each advancing group
  keeps the references the round carried so a continued round can reuse its exact scope. On a
  seed-try build chain, the fix-owning entry (single report, sole non-empty lane or finished merge
  entry) may also store an admitted `watch` (`StoredWatchResult`: `grade`, `head` and document
  basename), exposed once on the grouped round; ordinary `round-commits` entries leave `watch`
  absent;
- for a chained planning round, the deferral list its audit judged, which marks the round as
  chained, and the optional `openedSeriesScope` field holding the implementation step range when
  the chained call opened that range's series before its first audit (carried on the grouped
  planning round as `openedSeriesScope`);
- for a plan-scoped implementation round, the deferral list into Repo Edu its audit received, an
  empty one included, and an optional `requestedStop` (`"in-range"` or `"after-range"`) stored once
  on the answer-owning entry (report or merge) when a stop-after-round request ended a range run,
  exposed on the grouped `StoredImplementationRound` as `requestedStop` (`null` when absent);
- On a multi-lane plan, implementation or commit round, every report entry records the round's
  landed `commits`. The round's one `judge`, `pool`, fix `settling` line and implementation
  `requestedStop` sit once on the answer-owning entry (the finished merge entry, the sole lane
  holding findings or the first lane on a clean round; each clean lane keeps its own audit
  `settling` line). `groupRoundEntries` refuses rounds with zero report entries, more than one merge
  entry, missing or duplicate `auditorIndex` across two or more lanes, more than one non-null
  `judge`, a finished merge with fewer than two lanes holding findings or a `requestedStop` stored
  more than once, without a series answer or outside the answer-owning entry. When a fix settles a
  merged list, it updates every joined report finding with the accepted grade encoded against that
  finding's own `tier`:
  1. Copy the merged `outcome`.
  2. Take the accepted grade as `merged.finalTier ?? merged.tier`.
  3. When `outcome` is `kept` or `seed`, store `finalTier` as `null` if the accepted grade equals
     the report finding's own `tier`, and as the accepted grade otherwise.
  4. For any other outcome, store `finalTier` as `null`, because only a `kept` or `seed` finding
     records a final tier.
- `effectiveFindings` returns `merge.entry.findings` for a finished merge, `null` for a failed merge
  or an unmerged round with findings in two or more lanes, the sole non-empty lane's findings when
  one lane holds findings and `[]` when every lane is empty. `status` and `started` read from
  `lanes[0]` because `writeRoundEntries` writes one status and start time across every entry of a
  round. `landedCommits` deduplicates commits across all entries in first-seen order and `allPhases`
  flattens phase entries across all lanes and any merge entry.
- for a file-audit report entry, its Repo Edu-relative `source` path, `judgedRepos`
  (`["repo-edu"]`), the stored seeds handed to its audit and vet (`knownSeeds`, an empty list
  included), an optional 1-based `auditorIndex` on multi-auditor rounds and `judge: null` (a file
  audit runs no automatic series). When two or more reports of a multi-auditor file round hold
  findings, `<file-label>-rounds.json` stores one extra merge entry (`entryKind: "merge"`) for the
  round beside the per-report entries, holding `merger`, `settings: { merger, fix }`, `phases`
  (`merge` and `fix`), `reports: { merge }`, the numbered `groups`, the settled merged `findings`
  and any landed `commits`, while each report entry retains its own unmerged `findings`, reviews
  and stored contest winners. `writeRoundEntries` publishes all entries of one multi-auditor round
  atomically.

**A finding** holds one review per vetter of the panel: the vetter's tag, its verdict, its revised
tier and the rebuttal's answer to it.

- It keeps the audit report's ratings: the reach, the rarity and, beside a rarity other than
  `ordinary`, the harm level. A kept finding also keeps the record's tier, reach and rarity where a
  narrowing changed them, because those three set the commit subject's marks.
- A file-audit finding that needs a plan stores its `seed` (`name`, `scope` and repo-relative
  `files`) and omits `complexity` (because it names no correction). When no fix commit bullet
  cites it, it settles from the fix's `seeds` entry as `seed` (replacing `seed` with the fix's
  settled fields and recording any changed `finalTier`) or `dropped`. An uncited finding marked
  as needing no plan can also settle as `seed` from a `seeds` entry after a user ruling;
  settlement drops its `complexity` rating when attaching `seed`. When a fix commit bullet cites
  a finding, it settles as `kept` from that bullet and is not stored as a seed.
- An entry written before the rarity token keeps its old reach value and carries no rarity, harm or
  final rarity. The schema admits it and no reader converts it.
- A review records the verdict and any revised tier from the vet result.
- A finding with a contest or a split may also store its winner: `report`, `neither` or a list of
  vetter tags, with its reason and who named it, the user or the ruler. A user's winner also
  records whether the user's answer added a choice to it. A ruler's winner records whether it
  left a choice open. The runner asks for open choices again on a rerun.

**A later ruling** records its date and full reason in the `disproved` list. A detached entry
names the auditor's model and effort. An attached entry names its target, round and finding: the
merged finding number when the round holds a finished merge, or the single non-empty lane's finding
number when no merge ran. Rounds with a failed merge refuse later rulings because they have no
settled merged numbering.
An implementation finding names the coder's model and effort and its tier. It belongs only in
implementation round data and names no retained audit finding.

| Attached entry | Meaning |
| --- | --- |
| `side: "finding"` or neither field | The finding was wrong. |
| `side: "vet"` | The finding stood as written. |
| `revision: "<tag>"` in place of `side` | The named vetter's revision was right. |
| `vetters: ["<tag>", …]` in place of `side` | The named vetters' verdicts were right, as a round winner that lists them says. |

**Writes.** `RoundOutput` writes the settled findings as `in-progress` before later phases, then
replaces the entry with its final state. When a stop-after-round request cuts a range run short
after a finished answered implementation round, `RoundOutput.recordRequestedStop` rewrites that
round's entries with `requestedStop` set on the answer-owning entry. The writer checks the whole
object and publishes a complete replacement by temporary file rename.

### Step logs

Each started step writes `<stem>-impl-<step>-implement.md` and a matching `.log` in the round
folder. The transcript keeps the implementer's commentary, ruling replies and closing note. The log
records prompts, tool calls and the result object. An implementer that needs a ruling writes its
question to `<stem>-impl-<step>-implement-ruling.<tag>.md`.

A fresh implementer starts both the transcript and log empty. A recovery appends to both and opens
with the session it resumes. Both filenames omit the tag so they stay the same if settings
reclassify the coder between runs.

## Stopped rounds

A round stopped early when its round data entry says `failed`, `interrupted` or `awaiting-ruling`.
`stoppedEarly` in `round-data.ts` owns which statuses mean a stopped round, for this rule and for
the stopped-early mark of [where a range list starts](#where-a-range-list-starts).

### Which round continues

The command that opens a round on a target continues the target's newest round when that round
stopped early, matches the call (including planning phase and chained kind) and kept every
required audit report on disk: the single audit report on a single-lane round, or every saved
lane's indexed audit report (`auditorIndex !== undefined`, `reports?.audit === true` and the file
on disk) on a parallel round. When a stopped parallel round already holds landed commits
(`landedCommits.length > 0`), `latestStoppedRoundKind` still returns `"multi"` so
`multiFileRoundRun` refuses any missing audit report instead of silently opening a new round that
strands landed commits. `command.ts`, `file-audit-output.ts` and `seed-try-output.ts` route through
`prepareParallelRound` in `file-audit-round.ts` (which calls `latestStoppedRoundKind` and
`selectRoundRoute`). Each route reads through `readStoredRound` and restores its own round:
`roundRun` in `output-runs.ts` continues single-lane rounds (`lanes.length === 1`,
`merge.kind === "none"` and no `auditorIndex`), including chained rounds, and `multiFileRoundRun`
in `file-audit-round.ts` continues parallel rounds.

- A round without every saved lane's audit result and report on disk (and with no landed commits)
  opens a new round. This includes single-lane rounds stopped in their audit, parallel rounds
  stopped before every lane finished its audit and rounds kept before structured results. The
  current settings and any `--auditor` option apply to the new round.
- Only the newest round counts: a stopped round that a later round followed is never continued.
- A runner that is killed writes no entry, so its round is not continued either.
- A chained round's entry stores its deferral list, and a planning entry with that list marks the
  round as chained. A deferral list alone is no mark, because implementation rounds also receive
  and store the deferrals into Repo Edu.
- The kind match keeps a chained call from continuing an ordinary round whose audit report judged
  no deferral, which would close each deferral without an audit. When the kinds differ, the call
  opens a new round.

### What the continued round keeps

On a single-auditor round, the continued round keeps its number, its audit report, its transcript
and its log, which carry the audit's tag. On a multi-auditor round, it keeps its number, each
lane's indexed audit report (`-2-audit-<i>.<tag>.md`) and its shared tagless transcript and log
(`-1-round.md` and `-1-round.log`). It claims nothing and reopens the transcript and log for
appending. Its entry keeps the stored start time, because its kept audit report read the code then,
and the series rules and the range a bare plan name starts at read that time.

The runner restores saved state from the round's entry. It checks that kept report files exist.

1. `continuedSetup` restores the audit's launched selection, the stored deferral list, a commit
   round's original and audited commit groups and a file round's stored `knownSeeds`.
2. `reviewRound` restores the findings. It reuses saved reviews, rebuttal answers and winners
   when their reports and inputs still apply.
3. `runRound` carries forward commits the round already landed. This includes a round that waits
   for a ruling, starts a fresh fix or continues after its fix or clean completion ended.

Which saved results still count depends on the phase and the target.

- **Auditor.** The kept audit report fixes the auditor, so the audit and the rebuttal run on the
  selection the stored audit launched on.

- **Panel.** After the fix or clean completion, the round keeps its saved panel and measurements.
  An unfinished review uses the [current panel](sessions.md#selections).
  A vetter on that panel keeps its report when the tag matches and its result is stored.
  The other vetters on the panel run.

- **Other phases.** A saved rebuttal result counts when its report and the reviews it answers are
  kept. A saved ruler result also needs the ruler report under its current tag.

- **Winners.** A saved winner counts while the reviews it judged still apply. The runner records
  when a winner has an open choice and asks the user again before the fix.

- **Deferrals.** The fix of a chained round or a plan-scoped implementation round receives the
  stored deferral list, an empty one included, because the fix must cite the deferrals the kept
  audit report judged. A deferral that opened during the stop waits for a later round whose audit
  report judges it.

- **Commits.** A commit round keeps the exact commits and references its kept audit report judged,
  because the call's target has moved on to the fixes landed since.

- **Multi-auditor rounds.** `multiFileRoundRun` reads through `readStoredRound` and continues a
  stopped multi-auditor round (`stoppedEarly(round)`) across plan, commit, seed-try and file
  targets only when every saved lane finished its audit (`auditorIndex !== undefined`,
  `reports?.audit === true` and its indexed audit report file exists on disk) and the call still
  matches (including planning phase and chained kind). If any lane stopped before finishing its
  audit (and no commit has landed), the rerun opens a fresh round with current settings instead of
  continuing. Because a continued parallel round never runs an audit again, it keeps its exact
  saved lanes directly from stored entries without matching unfinished lanes or changing lane
  count. Each value a continued parallel round consumes follows one stored-versus-current rule:
  1. **Saved lanes, `auditorIndex`, auditor selections, tags and audit reports:** stored wins.
     Every lane finished its audit, so its kept audit report fixes its lane position, tag, auditor
     identity and rebuttal model. Added or removed auditors in settings apply on the next round (or
     next named file read).
  2. **Start time (`started`), commit groups (`originalGroups` and `groups`), `deferrals` and
     `knownSeeds`:** stored wins, matching single-lane continuation, because the kept audit reports
     read that scope, commit set, deferral list or seed list at that start time.
  3. **Vet panel (`vetters`):** before fix or clean settlement (`!settledMultiRound`), current
     panel wins (`panelPhases`), keeping any vet report whose tag matches a current vetter and
     exists on disk and running any other current vetter fresh. After settlement
     (`settledMultiRound`), stored panel and measurements win.
  4. **Ruler (`ruler`):** before settlement, current ruler wins (reusing a kept ruler report only
     when its tag matches the current ruler, the file exists on disk and the reviews it judged
     still apply). After settlement, stored ruler wins.
  5. **Merger (`merger`):** when `storedMerge.reports.merge === true`, its merge report exists on
     disk and every non-empty lane kept its full review, stored merger and merge report win. When
     `storedMerge` is absent, failed (`reports.merge === false`), missing on disk or invalidated by
     a rerun review, current merger wins and `Merge` runs fresh. After settlement, stored merger
     wins.
  6. **Fixer (`fixer`) and landed commits:** before settlement, current fixer wins when `Fix` runs
     and stored landed commits carry forward. When the stopped round already holds landed fix
     commits, continuation refuses before replacing the saved round if a missing audit, vet,
     rebuttal, ruler or merge report or a changed vet panel invalidates finding numbers those
     commits cite. Unstored choices (including mixed plan answers and keep-vs-drop) are asked
     again. After settlement, stored fix measurements and commits win.
  7. **Watch (`watch`):** current watch selection wins when watch has not finished yet; a recorded
     finished watch phase in `continuedSlots` is reused. On a seed-try build chain, if a watch
     succeeded and only the later series decision failed, continuation carries the saved
     `StoredWatchResult` through the rewrite of the same round without starting a second watch on
     the same head; if the watch itself failed, the landed fix stays preserved without advancing
     the grade and continuation runs a fresh watch if due.
  8. **Series pool (`pool`):** current `setup.pool` from settings wins when the round finishes and
     computes its series decision, matching single-lane continuation.

  When a stopped plan or commit round already settled its clean record or fix
  (`settledMultiRound`), continuation preserves its saved panel, ruler, merger and measurements and
  resumes directly at `concludeClean` or `concludeFixed`.

### Which phases run

The coordinator starts from the stored round entry. A report phase runs in a fresh session when
its result or report is missing. A planning round continues only in the same planning phase.
A hand edit to a report changes what a reader sees. Routing uses the stored results.
A continued round whose fix or clean completion already ended runs only what follows it.

### Auditor options on a rerun

When a target's newest round stopped early with every required audit report on disk, an `--auditor`
call finishes that round as its one round and prints that it continues it (naming the auditor on a
single-lane round, or the kept audit report count on a multi-auditor round). Running the command
again runs the chosen auditor. When the stopped round did not finish every lane's audit and opens
fresh, `--auditor` applies directly to that new round.

### The lines a stopped round prints

Every stopped round prints its `Session:` line and one `Rerun:` line that names the command that
continues it, whatever phase it stopped in, the watch included. `RoundOutput.recoveryText` picks
the line, and both the round's ending and the emergency ending print it.

- A resumed phase session cannot finish the round, because only the runner saves the reports and
  stores the entry, so no stopped round prints a `Resume:` line.
- The `Session:` line stays so the user can still open the stopped session and ask what went wrong.
- An audit that stops on a premise conflict is answered the same way: the user records the
  decision and types the command again, and the new round's audit reads the changed text.
- The close and an implementation step are no round phases and keep their own recovery, under
  [close](commands.md#close) and [implement](commands.md#implement).

The `Rerun:` line is the command the user typed, built from the parsed command line:

- The full-plan command is `pnpm audit-round run <stem>`, and `round` keeps its typed target and
  options.
- `round-commits` names its original commits by their six-character IDs, with `plan@` before the
  plan group's first. A `HEAD` form typed again names other commits once `HEAD` has moved, and the
  stopped round would not be found.
- A `round` typed without a target names the resolved stem on a rerun because another plan may
  have gained the newest stem commit.
- A `file-audit run` names its source file as `pnpm audit-round file-audit run <source>` (even when
  started from `file-audit run next`). `file-audit run next` also takes any stopped file audit
  first among unrecorded files in scope. Under
  [What the continued round keeps](#what-the-continued-round-keeps) (**Multi-auditor rounds**), the
  stopped round continues only when every auditor finished its audit and kept its audit report on
  disk, and opens a new round on that file otherwise. On a stopped parallel round that already
  landed a fix commit, the runner instead refuses the rerun if a required report (audit, merge, vet
  or rebuttal) is missing or the vet panel no longer matches the saved reviews.
- A stopped `file-audit build` (including one paused by a red watch) prints
  `Rerun: pnpm audit-round file-audit build <seed>` and continues only unfinished builds, chains
  (opening a red-paused chain normally with its retained fixes without repeating the finished round
  or stopping again on the old grade) or the report session.

When a stop-after-round request ends `round` or `round-commits` with work still remaining, the
runner also prints a `Rerun:` line built from `rerunCommand`:

- `round-commits` names its original commits by their six-character IDs (because a landed fix moves
  `HEAD`).
- A `round` typed without a target or with a bare plan name prints the plan name alone.
- A typed scope list prints only the remaining scopes in typed order: the current scope stays when
  its series still has work (stopped before a further round or before a chained deferral round) and
  is left out when stopped between scopes.
- `run` prints no second `Rerun:` line because its ending line already names
  `pnpm audit-round run <stem>`. A call that finished everything anyway prints no `Rerun:` line,
  and a failed or ruling-waiting round keeps its own line.

## Report lifecycle

The coordinator keeps every round file after a fix, failure, ruling or clean audit. Files stay
in the round folder until [the close](#the-close-move) or [the series move](#the-series-move).

`evidence.ts` owns the writes that change the evidence checkout: the evidence commit, the close move
and the series move.

### The evidence commit

The commit stages every uncommitted file in the evidence checkout and commits it under a plain
subject that names the runner command. It runs with hooks disabled and carries no capability tag
or model record, because nothing reads that log as a trajectory. `command.ts` calls it at two
moments, so every round file is in Git within one command of being written:

- Every command that may write a round file commits once it ends, after its run files close and
  whatever its outcome: the run, `init`, `round`, `round-commits`, `implement`, `close`, `mark`,
  `settle`, `disprove`, `split` forms other than `print` and `file-audit` forms other than `print`.
  The other commands, including `split print` and `file-audit print`, write nothing there, so a
  hand-run session's file waits for the next of these.
- Before each ruling wait, the shared wait commits too, because a further open decision replaces
  the ruling in the same file and the commit keeps every version.

The commit has these edges:

- A command refused for its arguments, exit code 2, wrote no round file and commits nothing. A
  test that drives the published entry with bad arguments therefore never commits the real
  checkout.
- A checkout with nothing staged gets no commit.
- A failure returns its reason instead of throwing, because the files stay in place and the next
  commit takes them. A failed commit prints one warning, on the round's output before a wait and
  on the error channel at the end, and leaves the command's exit code as it was.

### The close move

Loop-close moves every file of the closed plan that `planRoundFile` matches from the round folder
into the plan's own folder under `archive/` of the evidence checkout,
`plan-evidence/archive/<stem>/`, so the round folder lists live work only and the evidence root
lists only its groups. The stem names the folder whether the plan shipped or was aborted. The move
follows the round data's move beside the archived plan, under [close](commands.md#close), and a
close that finishes an earlier one moves the same way.

- A file of the same name there is replaced, because every earlier file is already in Git.
- The close log may still be open. A rename keeps its open handle on the moved file, so its last
  lines land there.
- The command's evidence commit takes the move.

### The series move

A completed commit series moves out of the round folder, so the folder lists live work only.
`command.ts` moves commit series through `evidence.ts`.

- **When.** A commit series completes when every requested round has run: an automatic `stop`
  answer or a finished `--auditor` round. A failure, an unanswered ruling and
  the round maximum with listed auditors still due leave it in the round folder. The series' ending
  keeps the maximum apart from completion, because both end the series without the user.
- **What.** `archiveSeries` moves the [files under a label](#round-files) into
  `commits/<label>/`. Each file keeps its name and contents. Renaming an open log keeps its handle
  valid, so the move's own line lands in the moved log. The command's evidence commit takes the
  move.
- **Rerun.** Before a series reads its history, picks an auditor or claims a round,
  `restoreSeries` moves any archived file of that label back and removes the emptied folder. The
  series then keeps its earlier fixes and its next number, and every later write uses the round
  folder.
- **A move cut short.** Each file moves by one rename, so it sits in exactly one folder at every
  moment. A rerun restores whatever the archive folder holds, so no file is lost and no number is
  claimed twice.
- A completed commit series started by `round-commits` moves out of `active/` into
  `commits/<label>/`. A seed-try chain keeps its runner-written files and round data in
  `plan-evidence/file-audits/tries/<seed>/try-<n>/` from the start and never moves to or from
  `commits/`. Its handoffs sit in `active/` while the chain runs or is paused on a red watch.
  `moveSeriesHandoffs` moves them from `active/` into the try folder when the chain ends (by `stop`,
  the round maximum or a rerun finding the last round already stopped) or when `file-audit keep`
  lands another chain of the try.
- The loose files directly in `commits/` are recovered evidence that no series owns.
