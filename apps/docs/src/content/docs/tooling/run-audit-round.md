---
title: Run an audit round
description: Choose a target and carry one audit through vet, rebuttal, fix and the series decision
---

An audit round turns one bounded plan, implementation range or commit set into a checked audit
report and a durable outcome, with a second assistant checking the first before anything lands.

| Fact | Detail |
| --- | --- |
| Owners | `tools/audit-round/references/targets-and-files.md` owns target resolution, `tools/audit-round/references/rounds.md` owns the phase sequence, `tools/audit-round/references/series.md` owns the series decision and `tools/audit-round/references/output.md` owns what a round prints. The audit, vet, rebuttal, ruler and fix workflows under `.agents/skills/` own their phases |

## Why a round splits into phases

One reading by one assistant can be wrong in a confident voice. The round therefore splits the
work so no phase checks itself:

1. **Audit.** Each due listed auditor reads the bounded target side by side (or one auditor runs on
   a single-lane re-read, `--fast` or `--auditor`) and returns any findings. Before reporting a
   runtime fault, the auditor traces a path from an operation or input to the wrong result.
   The code or proposed design can show this path before anyone encounters the fault.
   The runner writes each audit report. When every audit report is empty, the runner records a clean
   result and skips the remaining phases.

2. **Vet.** For each non-empty audit report, the runner
   [selects the panel](/repo-edu/tooling/runner-round/#phases-of-a-round) from the configured
   vetters. Each selected vetter checks the report's findings independently in a fresh session for
   authority, evidence and fit. Before checking ratings, each vetter traces the failure in the
   sources, including how the starting state can arise. If nothing stands, the verdict is
   `Drop`. If the remaining evidence changes what should land, it is `Revise`.

   A reach, rarity or harm value that a vetter reads differently is an `Accept` with a note,
   and the audit report's value stands. It is a
   `Drop` only when it puts the finding in a cell that a round does not raise, and a `Revise` only
   when its rarity changes the correction. A dispute on such a `Drop` or `Revise` reaches the ruler
   or you like any other. An empty audit report skips this phase.

3. **Rebuttal.** For each report with any non-accept verdict, a new session answers only revisions,
   drops and ruling items for that audit report, on the same model and effort as the audit. One
   rebuttal answers every vetter of that report. When every vetter accepts every finding, this
   phase is skipped.

4. **Ruler.** When a report's rebuttal contests a vetter's verdict, or two vetters give different
   verdicts, on a finding whose highest grade from the audit report or any vetter is C or D, a new
   session names the winner of each such dispute after opening every source it cites. Without such
   a dispute, this phase is skipped.

5. **Merge.** When two or more audit reports hold findings, one fresh read-only session joins
   findings with the same cause into one numbered list, dropping nothing and naming no user
   questions. When only one report holds findings, this phase is skipped.

6. **Fix.** Before the fixer starts, the runner asks you once for every winner and choice the
   reviews leave to you. When the rebuttal contests a vetter's verdict, or two vetters give
   different verdicts, on a finding whose highest grade is A or B, you name whether the audit
   report, one or more vetters by their tags or neither is right, and the runner records your
   one-line reason. You also give your choice on each referral no review disputes, each open
   choice the ruler states and, on a merged round, any fault kept by one report's review and
   dropped by another's. The fixer then reconciles the readings (from the merged list when Merge
   ran, or from the sole non-empty report) and applies the ruler's winners (unless superseded by
   your winner or keep-and-drop choice) and the winners and choices you gave. It applies the
   settled corrections and lands the records.
   It writes a ruling only for a decision it meets in its own work. The fix cannot commit until
   every required winner is recorded, and returning finished earlier fails the round. The audit
   target picks the fixer:
   - A planning round, or a commit audit of plan-repo commits alone, fixes on the configured
     planning fixer.
   - An implementation round fixes on the plan's assigned coder.
   - A commit audit with Repo Edu commits fixes on the first listed coder.

The audit, vet, rebuttal, ruler and merge phases are read-only. In an automatic series, due listed
auditors run their audit, vet, rebuttal and ruler lanes side by side, with a merge joining findings
when two or more reports hold any. The fix is the phase that receives authority to
change the judged repositories. Where due, a watch then checks the episode's trajectory. In an
automatic series the runner applies fixed rules to decide whether any listed auditor needs another
current read.

## A round or the full run

Every round runs in the runner, which has no chat command for a single phase. Use `round` for a plan
and `round-commits` for Git commits. Both carry the audit report through those phases and apply the
automatic-series rules. See [round and round-commits](/repo-edu/tooling/runner-round/). Use the bare
[`pnpm audit-round run <stem>`](/repo-edu/tooling/full-plan-run/) when the plan may also proceed
through later lifecycle stages without a planned reading between them.

For straightforward work, add `--fast` to any of these three commands. Each automatic series
uses the first listed auditor for its work class. Each round with findings uses the first
eligible vetter. The same auditor can read again when the series rules call for it.

## Targets

```text
pnpm audit-round round <stem>                 round selected from the plan's history
pnpm audit-round round <stem> plan            planning round after a step has landed
pnpm audit-round round <stem> <n>             one implementation step
pnpm audit-round round <stem> <a>-<b>         one implementation step range
pnpm audit-round round <stem> 2,3-5,6-7       several ranges, one series each
pnpm audit-round round-commits <commits>      work outside a plan
```

With `round-commits`, prefix the first plan-repository reference with `plan@`. Earlier references
belong to Repo Edu. With `round`, omitting the stem selects the active plan whose stem commit is
newest across both repositories.

Before implementation, a bare stem selects the planning round its history calls for. After every
step share and implementation marker has landed, it runs the plan's listed audit ranges and then
the full implementation range. After a stop that needs the user (a failed, interrupted or
ruling-waiting round, a red watch, a plan phase change or a stopped chained deferral round), it
starts at the range where the run stopped.

A planning round needs a committed plan. When no commit holds the plan file, the command stops
before any assistant starts and asks for the plan's `init` commit. Commit the plan and run the
command again.

## When a series stops

An automatic series stops when every listed auditor has a current read, the configured round maximum
is reached, a phase fails, a ruling is left unanswered, a watch grades red, a fix changes the
plan's phase or you request a stop after the current round. Before the fix the runner asks once for
every winner and choice the reviews leave to you and says whether the fix uses the auditor's model,
a vetter's model or neither. A fix's own ruling resumes the same fix on your reply before the
series continues.

A stop-after-round request lets the current round finish its fix, watch and ruling wait normally,
and keeps its series answer unless a post-round chained deferral round is withheld. The run then
stops before another round, another scope, a post-round chained deferral round or the next stage of
`run` starts. When the request stops before a post-round chained deferral round, the deferred plan
correction stays open, the implementation round holds no series answer and the rerun starts with
that planning round. When the request cuts work short, an active commit series stays in
`plan-evidence/active/` and `round` and `round-commits` print the `Rerun:` command that continues
from there. A call that ends naturally archives a finished commit series as usual and prints no
continuation command. Immediate interruption stays with Ctrl-C.

A round that stops early prints a `Rerun:` line. Run that command to pick up
from the saved audit result and report, when both exist. See
[Recover a run](/repo-edu/tooling/recover-run/).

The runner answers stop after the read floor. For a widening plan, the retained recommendation may
instead answer settle. During detailing before the ready marker, the answer is ready. These answers
do not make the user's lifecycle call; the full-plan run acts on settle and ready only because
its invocation granted them in advance.

## Following a round

The runner invokes `agy` for Gemini. The first startup each day that prepares assistant sessions
checks all three command-line programs for updates. If `agy update` fails, the runner warns,
continues and tries the update again on the next startup.

The terminal shows the target, phase selection, elapsed time and each phase's Markdown when no
viewer is listening or when you pass `--plain`. When the local viewer is listening on
`<cacheRoot>/viewer.sock`, long-running commands attach automatically: they stream live events to
the viewer and keep the terminal to the opening `Viewer:` URL, the `.log` path, phase start and
end lines, warnings, ruling notices, direct-fix notices, failure lines and the closing summary,
leaving prose, full reports, models tables, `-v` tool lines and the live status bar out of the
terminal. If the viewer is absent or stops mid-run, the CLI keeps running and writes all durable
files as usual.

Each session returns a result in a fixed form, and the runner writes the readable report from it.
The evidence checkout's `../plan-evidence/active/` folder keeps the transcript, tool log and
retained round data. Use
[Find round outputs](/repo-edu/tooling/find-round-outputs/) when you need the audit report, a vet
or rebuttal report or the complete conversation after the terminal has scrolled.

On macOS the runner keeps the computer from idle-sleeping for as long as it runs, on battery as
well, so an unattended run continues after the display sleeps. Closing the lid still puts the Mac
to sleep.
