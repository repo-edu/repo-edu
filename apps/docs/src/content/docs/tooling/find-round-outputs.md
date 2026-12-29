---
title: Find round outputs
description: Locate audit, vet, rebuttal and ruler reports, transcripts, rulings, logs and retained round data
---

Every planning and implementation round writes its files in `../plan-evidence/active/`, the
`active/` folder of the private evidence checkout beside the plan and Repo Edu checkouts. The plans
themselves stay in the plan checkout's `active/` folder. The files are named so a sorted file list
shows each plan's rounds in order.

| Fact | Detail |
| --- | --- |
| Owners | `tools/audit-round/references/targets-and-files.md` sections **Round files** and **Report lifecycle**. `.agents/references/round-protocol.md` section **Handoff** owns handoffs. The plan repository's `CLAUDE.md` owns archival |

## Naming

The common form is:

```text
<target>-<round>-<order>-<kind>.<tag>.<ext>
```

The target ends in `-plan-audit` for a planning round and `-impl-audit-<a>..<b>` for an
implementation range. A one-step range repeats its endpoint. Implementer files use `-impl-<step>`,
so a sorted file list shows a plan's implementer files, implementation audits and plan audits as
three separate groups. Commit targets begin with `commit-`, so every commit audit sorts together.
Outside a seed try, the same label opens every commit the audit lands, as in
`commit-804833/commit-audit`. A clean commit audit lands one empty record so
`git log --oneline` shows that the audit ran.

The terminal and log show the round title at the start of the run and again above each later
phase's start line. The title includes the file round number. For a planning round it also counts
from the plan's latest settle or reopen marker, as `(detailing round 3, file round 6)`.
The order number places the phases in reading order, and a skipped phase leaves a gap. The
three-letter tag identifies the assistant, model tier and effort that wrote the file. The claim, the
settle and reopen markers and the handoff carry no tag.

## Which file to open

| File | What it contains |
| --- | --- |
| `-0-claim.md` | Empty reservation for the round number |
| `-0-settle.md`, `-0-reopen.md` | Empty marker files showing where the plan's shape closed or reopened among its rounds |
| `-1-round.<tag>.md` | Complete audit, vet, rebuttal, merge, ruler and fix conversation, including ruling replies (tagless `-1-round.md` on multi-auditor rounds). A saved watch document appears under `## Watch`. |
| `-1-round.<tag>.log` | Tool calls, phase results as JSON and prompts with supplied instruction contents omitted (tagless `-1-round.log` on multi-auditor rounds) |
| `-2-audit.<tag>.md` | Audit report and its target, judged repositories and audited heads (`-2-audit-<i>.<tag>.md` per lane on multi-auditor rounds) |
| `-3-vet.<tag>.md` | Vet report: one vetter's verdicts on every finding; a round keeps one per vetter of its panel (`-3-vet-<i>.<tag>.md` per lane on multi-auditor rounds) |
| `-4-rebut.<tag>.md` | Rebuttal report: the rebuttal's answers to each vetter's revisions, drops and referrals, each naming its vetter (`-4-rebut-<i>.<tag>.md` per lane on multi-auditor rounds) |
| `-5-merge.<tag>.md` | Merge report: one numbered list joining findings across two or more audit reports |
| `-6-rule.<tag>.md` | Ruler report: the ruler's winner and reason for each contest or split on a C or D finding, and the sources it opened (`-6-rule-<i>.<tag>.md` per lane on multi-auditor rounds) |
| `-7-ruling.<tag>.md` | The fix's current open decision |
| `-9-watch.<tag>.md` | The episode's admitted green, amber or red trajectory judgement |
| `<stem>-plan-rounds.json` | Machine-owned retained data for planning rounds |
| `<stem>-impl-rounds.json` | Machine-owned retained data for implementation rounds |
| `<commit-label>-rounds.json` | Machine-owned retained data for one commit series |
| `<stem>.requirements.<chat>.md` | One contributing chat's current requirements file for a topic (short lowercase alphanumeric `<chat>` label) |
| `<stem>.statements.<chat>.md` | One contributing chat's picker-only original-statements file holding solution-naming statements or evidence |
| `<stem>-init-<call>.log` | Log of one [init stage](/repo-edu/tooling/init/) under `run` or `init` (two-digit call number) |
| `<stem>-init-<call>-design-<n>.<tag>.md` | One designer's saved four-question Markdown design from that `init` call (`<n>` is the designer's 1-based position in `planDesign.designers`) |

The audit report opening is the quickest authority for what was judged. It names the resolved
target, repository set and the heads captured when the audit began.

The round-data files record each round's scope, settings, phases with their reported models, landed
commits, findings, status, series answer and the resolved auditor list for new automatic rounds.
[`pnpm audit-round models`](/repo-edu/tooling/models/)
reads them, and [`pnpm audit-round disprove`](/repo-edu/tooling/disprove/) adds your later rulings
on audit findings or vet verdicts to them. They are machine artifacts and must never be edited by
hand.

## Plan init files

Each init stage, standalone or under `run`, writes its call log and saved
independent designs in `../plan-evidence/active/` beside the contributing chats'
`<stem>.requirements.<chat>.md` and `<stem>.statements.<chat>.md` files.

```text
<stem>-init-<call>.log
<stem>-init-<call>-design-<n>.<tag>.md
```

Every call takes the next call number (`01`, `02`, …) and runs all designers again from scratch.
Designs from earlier calls stay in `../plan-evidence/active/` as evidence only; the picker reads
only the designs of its own call. At loop-close, all requirements files, original-statements files,
init logs and saved designs move into `../plan-evidence/archive/<stem>/` with the plan's other
round files.

## Implementer files

Each implementer writes its files in the same folder.

```text
<stem>-impl-<step>-implement.md
<stem>-impl-<step>-implement.log
<stem>-impl-<step>-implement-ruling.<tag>.md
```

Open the transcript for the implementer's commentary and final summary. Open the log for prompts,
tool calls and the result as JSON. A recovery appends to both files. The ruling file holds the
implementer's question when it needs your decision.

## What remains

For plan rounds and ordinary commit series, nothing deletes a round's files. Claims, markers,
transcripts, logs, reports, rulings, watches, handoffs and round data stay in
`../plan-evidence/active/` after a fix, a ruling or a clean audit.

At loop-close, the plan and its plan-scoped round data move into the plan's archive folder. The
runner then moves every other round file of the plan, the close log included, into
`../plan-evidence/archive/<stem>/`, so `../plan-evidence/active/` lists live work only. Look there
for a closed plan's reports by its stem, whether it shipped or was aborted. Briefs stay beside the
plan.

An ordinary commit series has no close. Its files and data stay in `../plan-evidence/active/` while
it runs or waits for you. Once every requested round has run, on a runner stop or a finished
`--auditor` round, the runner moves them all into `../plan-evidence/commits/<commit-label>/`. A
failure, a pending ruling or the round maximum with listed auditors still due leaves them in place.
Auditing the same commits again moves the series back first, so it keeps its earlier fixes and
continues its round numbers.

A seed-try build chain keeps its runner-written round files, including watches and round data, in
`../plan-evidence/file-audits/tries/<seed>/try-<n>/`. Its handoffs sit in `../plan-evidence/active/`
while the chain runs or is paused on a red watch and move to that try folder when the chain ends or
another chain of the try is kept. Continuing a try uses the same folder. Starting a new try leaves
the earlier folder intact.

## File split outputs

Split commands other than `split print` read and write per-file outputs directly in
`../plan-evidence/splits/<source path>/`, never in `../plan-evidence/active/`. The shared record
file `../plan-evidence/splits/records.json` sits beside the source folders. In the evidence
checkout, `split print` reads only `../plan-evidence/splits/records.json`. It writes nothing
and commits nothing.

| File | What to open it for |
| --- | --- |
| `call-<n>-<form>.log` | The log of one split call on this source file. `<n>` counts the file's calls in order and `<form>` is `run`, `design`, `pick`, `try` or `apply`. |
| `design-<n>.<tag>.md` | The numbered design (by a designer or repaired by the picker). Pass its number to `split apply` to carry it out. |
| `pick-<n>.<tag>.md` | The designs judged, the picker's reasons and any repairs. Report numbers count separately from design numbers. |
| `designs.json` | The writer of each numbered design and each designer's position and density. |
| `../plan-evidence/splits/records.json` | Shared record file beside the source folders. Holds each judged source file's latest split result (`made`, `fine`, `blocked` or `checks-failed`), a blocked result's cure, line count and message. |

Per-file outputs stay in `../plan-evidence/splits/<source path>/` and
`../plan-evidence/splits/records.json` stays beside them across `run`, `design`, `pick`, `apply` and
failed sessions.

## File audit outputs

Each source file's file-audit rounds live directly in `../plan-evidence/file-audits/<source path>/`,
never in `../plan-evidence/active/`. Each round uses the file-audit label `file-<file-name>-<hash5>`
as its target prefix, with the same phase order numbers as other rounds (no ruler, glance or watch,
unlike a seed-try build chain) and stores its machine-readable round data beside them in
`<file-label>-rounds.json`. On a multi-auditor file round, the shared transcript and log omit the
tag (`-1-round.md` and `-1-round.log`), each auditor's report files carry its 1-based position in
`fileAudit.auditors` (`-2-audit-<i>.<tag>.md`, `-3-vet-<i>.<vetTag>.md`, `-4-rebut-<i>.<tag>.md`),
an optional merge writes `-5-merge.<tag>.md` and `<file-label>-rounds.json` keeps one entry per
report plus a merge entry (`entryKind: "merge"`) holding the merge, the fix and any landed commits.
Clean file rounds and seed-only file rounds land no commit in Repo Edu; their audit reports and
round data stay in the source's evidence folder.

The shared record file `../plan-evidence/file-audits/records.json` sits beside the source folders.
When a file audit finishes, the runner writes or replaces that file's record with its result
(`sound` or `findings`), audited `head`, line count, fixed-finding count, landed fix commits,
kept seeds (`name`, `scope`, `files`, `tier`, `rarity` and optional `harm`) and each auditor's
counts (reported, per-tier kept fixes, kept seeds and dropped findings, audit duration and, on
multi-auditor rounds, alone, shared, missed and plan-answer disagreements). A file audit that stops
early writes no record, so a later `file-audit run next` takes that file first among unrecorded
files in scope. The rerun continues the stopped round only when every auditor finished its audit
and kept its audit report on disk, and opens a new round on that file otherwise. On a stopped
parallel round that already landed a fix commit, the runner instead refuses the rerun if a required
report (audit, merge, vet or rebuttal) is missing or the vet panel no longer matches the saved
reviews.

In a seed try, look for `<seed>/try-<n>-build-<i>` in the Git log. The build's fixes
and clean records add `-audit`. The round files still use the `commit-` label based on the
first six characters of the original build commit ID.

Each seed try keeps its runner-written outputs directly in
`../plan-evidence/file-audits/tries/<seed>/try-<n>/`, never in `../plan-evidence/active/` or
`../plan-evidence/commits/`. That folder holds the checked try record `try.json` (seed snapshot,
start commit, per-chain build and series state including `red-watch` pause state and `watchFile`,
runner counts, report results and any pass decision or kept commits), the rendered report
`report.md`, `report.log`, each build's `build-<n>.md`, `build-<n>.log` and
`build-<n>-ruling.<tag>.md` and each chain's runner-written `commit-` round files (including any due
`-9-watch.<tag>.md` watch documents) and `<commit-label>-rounds.json` (which stores each admitted
watch grade beside its fix-owning entry without touching plan `watch.json`). A chain's handoff sits
in `../plan-evidence/active/` while the chain runs or is paused on a red watch. It moves to the try
folder when the chain ends or another chain of the try is kept.

While a try is open, find build `i` on `<seed>/try-<n>/build-<i>` in `../repo-edu-tries`.
After the report or an early keep, open `<seed>/try-<n>:` on `main` for the original commit IDs.
Keeping a chain or starting a new try removes the working folder `../repo-edu-try-<seed>-<i>`
and its branch. See
[Keeping builds on GitHub](/repo-edu/tooling/file-audit/#keeping-builds-on-github).

Numbering starts at `try-1` for each seed. The current try is the highest numbered folder with
`try.json`. A folder without a record takes no number. A new try uses the next number.

`file-audit print` and `file-audit print seeds` read `../plan-evidence/file-audits/records.json`,
each seed's current `try.json` and the round data for the seeds they show. `file-audit print next`
checks area exclusions, `records.json` and stopped file audits. `file-audit print areas` reads the
area model alone. `file-audit print pending` reads the current try records and checks `records.json`
for fixes made outside a try. All print commands are read-only.

## Commits

The evidence checkout is a private Git repository. Every runner command that may write a round file
commits all of its uncommitted files when it ends, whatever the outcome, unless it refused its
arguments, and a round also commits just before it waits for your ruling. A file you or a hand-run
session writes there is committed by the next such command. Use `git log` in `../plan-evidence/` to
read an earlier version, such as a ruling the same fix later replaced. You push the repository
yourself.

## Handoffs

`<stem>-handoff.<sha>.md` is a short-lived brief for the next round, keyed to the six-character
commit suffix. It is not an ordered phase file. The next eligible round consumes it, while a clean
audit leaves it untouched.
