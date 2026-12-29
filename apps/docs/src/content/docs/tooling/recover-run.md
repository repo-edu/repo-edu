---
title: Recover a run
description: Continue a stopped round, implementer or close after a failure or unanswered ruling
---

Recovery finishes the open work from its existing files. A stopped round is continued by typing
the same runner command again, and the runner prints that command. An implementer and a
close keep their own recovery.

| Fact | Detail |
| --- | --- |
| Owners | `tools/audit-round/references/ownership.md` maps source files. **Stopped rounds** in `tools/audit-round/references/targets-and-files.md`, `roundRun` in `tools/audit-round/src/output-runs.ts` and `latestStoppedRoundKind` and `multiFileRoundRun` in `tools/audit-round/src/file-audit-round.ts` own round continuation. **Invocation** in `tools/audit-round/CLAUDE.md` covers stopping the runner |

## A stopped round

A round stops early when a phase fails, when you leave a ruling unanswered, when you press Ctrl-C
or when you close the terminal. It prints the failed session and one line that names the command
that continues the round:

```text
Session: <session-id>
Rerun: pnpm audit-round run <stem>
```

Correct any problem the failure names, such as a usage limit, a model name in the settings or a
premise the plan must settle. Then run the printed command. It repeats the command you typed, so a
full-plan run prints `pnpm audit-round run <stem>` and a `round` command prints its own target and
options. Four targets are spelled out instead:

1. A commit audit names its commits by their IDs, because a `HEAD` form would name other commits
   once `HEAD` has moved.
2. A `round` typed without a target names the plan it chose, as `<stem>.md`, because another plan
   may hold the newest stem commit by the time you rerun.
3. A `file-audit run` names its source file as `pnpm audit-round file-audit run <source>` (even
   when started from `file-audit run next`). Rerunning `file-audit run next` also takes a stopped
   file audit first among unrecorded files in scope. As described below, the stopped round
   continues only when every auditor finished its audit and kept its audit report on disk, and
   opens a new round on that file otherwise. On a stopped parallel round that already landed a fix
   commit, the runner instead refuses the rerun if a required report (audit, merge, vet or
   rebuttal) is missing or the vet panel no longer matches the saved reviews.
4. A stopped `file-audit build` (including one paused by a red watch) names its seed as
   `pnpm audit-round file-audit build <seed>` and continues only unfinished builds, chains or the
   report session without repeating finished work. If a build chain's glance, watch session or watch
   publication fails after a fix lands, the landed fix stays preserved without advancing the chain's
   grade, and the rerun reuses the settled round and runs a fresh watch if due. If the watch saved
   and only the later series decision failed, the rerun carries the saved watch result through the
   rewrite of the same round without running a second watch on the same head. When a chain pauses on
   a red watch, its stop notice and the stopped-try summary name the seed, coder number, watch path
   and build command, and the summary adds the paused chain's `keep` command. Read the watch first.
   Then keep the paused chain as it stands, keep a sibling or rerun to continue that chain from its
   retained fixes without repeating the finished round or pausing again on the old grade. Rerunning
   `file-audit build next [n]` gives unfinished tries priority. Use `file-audit print pending` to
   find earlier completed tries that still need a decision.

If a report was saved or a chain landed but the command failed, follow
[If archiving or removal stops](/repo-edu/tooling/file-audit/#if-archiving-or-removal-stops).
When a keep could not save the landed IDs, repair it before running another command on that try.

The rerun continues the round when the runner saved the audit result and its report still exists.
The round keeps its number and adds to its transcript and log. A report phase runs in a new session
if its saved result or report is missing. After the fix or clean completion, the round keeps its
original panel and the time each vetter spent. An unfinished review uses the current panel for the
auditor to decide which reviews and decisions still apply. On implementation workflows, that panel
excludes the auditor's assistant when `implementationSelfVetExclusions` lists it. A phase still to
run takes the current settings, so a vetter you switched after a usage limit runs on the new
selection. The audit and the rebuttal keep the auditor of the kept audit report.

A stopped multi-auditor round continues only when every saved auditor finished its audit and its
indexed audit report still exists on disk. It keeps its exact saved lanes, finished reports, kept
ruler reports and stored contest winners without running any audit again. A kept merge report is
reused only when every non-empty report kept its full review; when a vet, rebuttal or ruler reruns,
the merge runs fresh on the current merger selection. If a multi-auditor round stops before every
auditor finishes its audit (and no fix commit landed), the rerun opens a new round with current
settings and every due or configured auditor reads again.

Editing a report changes what people and later sessions read. The runner uses
the saved results to decide which phases still need to run.

A round that stopped before its audit finished opens a new round. This includes single-report
rounds that stopped in their audit, multi-auditor rounds where any auditor did not finish its audit
and rounds kept before structured results. This is
also how a premise stop is answered: record the decision in the plan or in `BOUNDARIES.md`, then
run the printed command, and the new audit reads the changed text.

With `--auditor`, continuing a stopped round is the call's one round; running the command again runs
the chosen auditor.

When a stop that needs the user (a failed, interrupted or ruling-waiting round, a red watch, a plan
phase change, a stopped chained deferral round or a stop-after-round request) ends a plan's audit
range series, a rerun of the plan name starts at the right range. Stopping inside a range (with
another round due, a withheld chained deferral round or the full range reaching the round maximum
before close) restarts at that range. Stopping after a range finished before a later range restarts
at the next range, until a later round starts on that next range. Stopping after the full range
ended on `stop` sends a `run` rerun straight to close when the full range still meets the close
condition in [the full run's stage table](/repo-edu/tooling/full-plan-run/#behaviour) (no other
file-changing stem commit has landed in either repo since that round started). The ranges before the
restart point are not audited again, and the full range at the end still reads every step. A list of
scopes you typed runs as typed.

When a stop-after-round request ends `round` or `round-commits` with work still remaining, the
current round finishes normally and the runner prints a `Rerun:` line that goes on from there: the
original commit IDs for a commit audit (so a landed fix that moved `HEAD` does not start a new
series), the plan name for a targetless or bare-plan `round`, or only the remaining scopes of a
typed scope list (keeping the current scope when its series still has work and omitting it when
stopped between scopes). `run` prints its usual ending line naming `pnpm audit-round run <stem>`
and adds no second `Rerun:` line.

The `Session:` line names the stopped session, so you can still open it and ask what went wrong.
A resumed session cannot finish the round, because only the runner saves the reports and stores
the round's data.

## A ruling the round still needs

When the rerun reaches the fix with a question still open, the runner asks it again before the
fresh fix starts. The runner prints the ruling notice and waits; the terminal asks nothing. Answer
with `/ruling` in Claude or Antigravity or `$ruling` in Codex. For each missing winner, give
`report`, the tags of the vetters that were right or `neither` with a one-line reason. For each
open choice, give what the fix should do.

A winner you already gave is stored and is not asked again. A choice is asked again, because it is
not stored. A free reply you gave a stopped fix's ruling is lost, because the fresh fix does not
have it; it writes its ruling again when the decision is still open.

## A stopped plan init

The [full run](/repo-edu/tooling/full-plan-run/) and [standalone init](/repo-edu/tooling/init/)
both print the failure reason and session ID when a designer or the picker fails.

- If the picker stopped on a product choice, answer in a contributing chat so it updates its
  `<stem>.requirements.<chat>.md` file in place.
- If no plan exists, resolve the failure and repeat the original command. It runs all configured
  designers again so each design reflects the current inputs. Earlier calls' designs remain in
  `../plan-evidence/active/` as evidence only.
- If the picker committed `<stem>/init` before it failed, repeat `pnpm audit-round run <stem>`
  to continue from that plan. After standalone `init`, use `pnpm audit-round round <stem>` to
  start the planning audits.

## A failed implementer

An implementer failure prints the runner entry that started it with this option added:

```text
--resume <step>:<session-id>
```

Run the whole printed command, for example:

```text
pnpm audit-round implement <stem> <scope> --resume 3:<session-id>
pnpm audit-round run <stem> --resume 3:<session-id>
```

The runner reads Git first. It resumes the session only if that step is selected and still has a
pending repository share. If the share already landed, the session stays unused and fresh
implementers take the remaining steps. The step's existing log gains the recovered turn.

An implementer left at a ruling prints the implementer's assistant recovery command instead
of `--resume`. Answer in that session, then rerun the original runner command without attaching a
second implementer. Git shows the runner which shares remain.

## A failed close

A failed close prints its assistant recovery command when the runner knows the session. Run it as
printed. The command reopens the stopped session in the terminal and waits for input. It sends no
prompt. Type what the session should do, such as continue the close or answer the question it
stopped on. A resumed close may finish the files and commits it owns. Then run the `close`
command again, and it finishes any move the session left to the runner.

A startup failure can happen before a session exists. In that case no recovery command is printed;
fix the startup problem and rerun the original command.

## When recovery is complete

A continued round is complete when the runner ends it as finished, which it records in the round's
data like any other round.

For an implementation `--resume <step>:<session-id>` route, recovery is complete only when the
implementer reports success and the runner verifies its landed commit. A known session by itself
proves neither.

For an assistant recovery command, read the final session's result. The stopped runner does not
verify it. If the command fails again, use the newest printed command because it carries the
current resumable session.
