---
title: "pnpm audit-round run <stem>"
description: Start from requirements or an active plan and continue through close with pnpm audit-round run
---

`pnpm audit-round run <stem>` takes a topic through close. It continues an active plan from its
current stage. For a new topic, it first turns your requirements into a committed plan.

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root; arguments mean the same from either |
| Owners | `tools/audit-round/references/commands.md` describes the run. `tools/audit-round/references/targets-and-files.md` gives its output paths. The workflows under `.agents/skills/` and `../plan/.agents/skills/` own each stage |

## Usage

```text
pnpm audit-round run <stem>                               start from requirements or continue an active plan
pnpm audit-round run <stem> --fast                        use one auditor and one eligible vetter per series
pnpm audit-round run <stem> -v | --verbose                also show assistant tool calls
pnpm audit-round run <stem> --plain                       keep full terminal output without attaching to the viewer
pnpm audit-round run <stem> --resume <step>:<session-id>  resume the failed implementer the runner printed
pnpm audit-round run -h | --help                          show help for the run command
```

```text
pnpm audit-round run tooling-help-pages
pnpm audit-round run tooling-help-pages --resume 2:019a5d7d-example
```

The stem is the plan filename without `.md` or `-widen`. Add `--fast` for straightforward plans.
Each series uses its first listed auditor and each round uses its first eligible vetter.
Ready still assigns the next coder in rotation. On a normal run, each series opens with every
listed auditor without a current read, side by side in list order, or every listed auditor when all
already have current reads.
Every series also runs the glance and the watch. Use
[`pnpm audit-round round`](/repo-edu/tooling/runner-round/) for one explicitly selected auditor, no
watch or a single scope, and the stage commands when you want to read between stages.

## Starting files

1. **Active plan.** A chat that wrote `../plan/active/<stem>-widen.md` or `../plan/active/<stem>.md`
   commits it as `<stem>/init`. The plan takes precedence even while its requirements are present.
2. **New topic.** Put one or more `<stem>.requirements.<chat>.md` files in
   `../plan-evidence/active/`. All configured designers work independently, even with `--fast`.
   The picker chooses or combines their designs and commits the plan. The runner verifies the
   commit and starts widening or detailing according to the filename.

Use [`pnpm audit-round init <stem>`](/repo-edu/tooling/init/) to stop after the picker commits.

## Behaviour

Invoking the run is your settle, ready and close call given in advance. The run settles the plan
when the runner answers settle after the widening read floor, marks it ready after the detailing
read floor and closes it after a range series that needed nobody, through the same functions and
commit forms as [`settle`](/repo-edu/tooling/settle/), [`ready`](/repo-edu/tooling/ready/) and
[`close`](/repo-edu/tooling/runner-close/).

Once a plan exists, its filename and both Git histories determine the next stage.

| Plan state | Stage that starts |
| --- | --- |
| The filename ends in `-widen` | The widening series, which challenges the plan's shape |
| Settled, with no `ready` marker in the plan repo | The detailing series, which completes the brief |
| Ready, with a pending step share or a missing or stale `implemented` marker | The [implementation](/repo-edu/tooling/implement/), one fresh implementer per pending step |
| Every share landed with current markers | The audit range series: each listed range, then the full range |
| The full range's newest round ended on a runner stop and no file-changing stem commit landed in either repo since it started, other than the round's own | The close |

After settle or ready the run reads the stage again, because a plan reopened after its ready marker
keeps the marker and goes on to the implementation or the range series. During the audit ranges a
runner stop or the round maximum ends only that range, and the run continues to the next range or
the close.

The run keeps no state of its own. Each stage prints its own lines and keeps its own files, and the
run adds one line per stage start and one ending line naming the stage it ended in and the stages it
completed. Running the same command again reads both repos again and continues from where the plan
stands. In the audit range series it starts at the range where the run met a stop (a failed,
interrupted or ruling-waiting round, a red watch, a plan phase change, a stopped chained deferral
round or a stop-after-round request): at the stopped range when stopped inside a range or after the
full range reached the round maximum before close, at the next range when stopped between ranges
until a later round runs there, or straight at close after the full range ended on `stop` while the
close condition in the stage table above still holds. The ranges before the restart point are not
audited again, and the full range at the end still reads every step.

`--resume` attaches the printed implementer session only when the run starts in the implementation
and that step is still pending. Otherwise the run prints that the session stays unused and continues
with fresh implementers.

## Output

When starting from requirements the run saves the
[init log and independent designs](/repo-edu/tooling/find-round-outputs/#plan-init-files) alongside
the requirements. The picker commits `<stem>/init` in the plan checkout. Both starts then produce
the same records.

1. **Each audit round** leaves its claim, transcript, log and round data in
   `../plan-evidence/active/`, as [`pnpm audit-round round`](/repo-edu/tooling/runner-round/#output)
   describes.
2. **Settle** renames the plan and commits `<stem>/settle`; **ready** commits the empty
   `<stem>/ready` marker with the assigned coder.
3. **The implementation** leaves one checked step commit per hosting repo, each repo's `implemented`
   marker and a transcript and log for each started step.
4. **The close** archives the plan, writes the closing commits and moves the plan's round files,
   its log `<stem>-close.<tag>.log` included, into `../plan-evidence/archive/<stem>/`.

[Find round outputs](/repo-edu/tooling/find-round-outputs/) names every file and when it goes.

## Refuses when

The runner prints `audit-round: <reason>` and starts nothing. A refusal from the argument parser
prints its own line without that prefix. An argument refusal exits with status 2 and any other
refusal with status 1.

1. **No active plan has that stem and the topic cannot start.** A new topic needs a requirements
   file and clean target paths. An archived plan stays closed even if its requirements are still
   in the active folder. Use `pnpm audit-round close <stem>` to finish an interrupted move.
2. **No commit holds the plan file.** `<file> has no commit, so a planning round cannot start.
   Commit it first as <stem>/init <tag>: <sentence>.` The widening and detailing stages refuse
   before any assistant starts.
3. **The stem is a path.** `Name the plan by its stem, such as <stem>, without a path.`
4. **An option comes before the subcommand.** `pnpm audit-round -v run <stem>` reports
   `unknown option '-v'`. Put the option after `run`.

## Stop and recovery

If the picker asks a product question, answer it in a contributing chat and repeat the command.
Until a plan exists, each attempt starts fresh designs. If the picker committed before it failed,
the next run continues from the committed plan. See
[A stopped plan init](/repo-edu/tooling/recover-run/#a-stopped-plan-init).

Later stages print their own recovery commands.

1. **A ruling needs your answer.** Before an audit fix the runner asks for the decisions the round's
   reviews leave to you; a fix or an implementer writes its own question. The terminal
   prints a notice and, on macOS, a dialog window that stays until you click OK. You answer in a
   Claude or Antigravity chat with `/ruling <stem>` or a Codex chat with `$ruling <stem>`. Once the
   chat sends your answer, the fix starts or the same session resumes, and the run continues. Ctrl-C
   in the terminal leaves the question unanswered and ends the run. A round prints the `Rerun:`
   command that continues it; an implementer prints its session's recovery command. See
   [Answer a ruling](/repo-edu/tooling/answer-ruling/).
2. **A phase or implementer failed.** Fix any outside problem the failure names, then run the
   printed `Rerun:` command, which is `pnpm audit-round run <stem>`, or the printed `--resume` form
   of it for a failed implementer. Both commands keep `--fast` if you used it. The rerun can
   continue a stopped round from its saved results and reports. See
   [Recover a run](/repo-edu/tooling/recover-run/).
3. **The watch grades the episode red.** Read the named `-watch.md` file and act on it before you
   rerun.
4. **A fix changed the plan's phase.** For example an implementation-audit fix renamed the plan to
   `<topic>-widen.md`. Read the correction, then rerun to start from the new phase.
5. **Widening or detailing ended without settle or ready.** A retained `keep open` recommendation or
   the round maximum ends the run in these stages. Supply the evidence or decision its reason names,
   then rerun.
6. **Settle or ready refused.** The lifecycle call refuses, for example when the plan file has
   uncommitted changes. Resolve the named condition and rerun.
7. **The close needs your word.** It asks, for example, to archive with an open deferral, and fails
   with the question. Run its printed `Resume:` command and answer in that session.
8. **You requested a stop after the current round.** The current round finishes its fix, watch and
   ruling wait normally, and keeps its series answer unless a post-round chained deferral round is
   withheld. The run then stops before the next round, next scope, post-round chained deferral
   round, `settle` or `ready` call or next stage, exits cleanly with status 0 and prints the usual
   `run` ending line. When the request stops before a post-round chained deferral round, the
   deferred plan correction stays open, the implementation round holds no series answer and the
   rerun starts with that planning round. Run `pnpm audit-round run <stem>` again to continue: in
   the audit range series, a rerun resumes at the same range when stopped mid-range or after the
   full range reached the round maximum, at the next range when stopped between ranges (until a
   later round runs there) and straight at close after the full range ended on `stop` while the
   close condition in the [stage table](#behaviour) still holds. After a stop on a `settle` or
   `ready` answer, typing the printed `settle` or `ready` command first avoids one extra planning
   round.
