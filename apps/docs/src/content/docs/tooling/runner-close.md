---
title: pnpm audit-round close
description: Archive a finished or aborted plan episode and write its closing records
---

`pnpm audit-round close` is the one entry to loop-close: it runs one close session that
archives an active plan and writes each hosting repo's closing commit. The runner then moves and
commits the plan's round data and moves the plan's other round files itself. The chat commands
[`/close`](/repo-edu/tooling/close/) and `$close` run it for you.

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root; the close session works in the plan checkout |
| Owners | `tools/audit-round/references/commands.md` owns the command. `../plan/.agents/skills/close/references/workflow.md` owns loop-close and its closing records |

## Usage

```text
pnpm audit-round close <stem>                      close the named shipped plan
pnpm audit-round close                             close the plan pnpm audit-round plan prints
pnpm audit-round close <stem> --aborted "<reason>" archive an episode that never shipped
pnpm audit-round close [stem] -v | --verbose       also show assistant tool calls
pnpm audit-round close [stem] --plain              keep full terminal output without attaching to the viewer
pnpm audit-round close -h | --help                 show the command's help
```

Quote an abort reason that holds spaces; it becomes the archive's `README.md` text.

## Behaviour

Run it once implementation and its audits have finished, or to abandon an episode. The command does
not run missing audits first; the close session checks for them and asks.

Before any assistant starts, the runner resolves the plan and its open deferrals, the accepted
corrections that still belong in the other repo. A close without `--aborted` needs the plan's
`ready` marker, because the plain archive form records shipped work. One session then runs the
loop-close workflow on the `close` selection in `tools/audit-round/settings.json` and receives the
deferrals in its arguments. The session returns its status and closing note in fields the runner
checks. The runner displays the note in the terminal.

Before it moves anything, a completed plan's close session checks four things. An aborted plan
skips the first three.

1. **A whole-plan audit.** Either repo holds an implementation-audit record over steps 1 to the
   last step that is newer than the last step commit.
2. **Current `implemented` markers.** Each hosting repo has one newer than its last hosted step. A
   missing or stale marker is named once in the report and does not stop the close.
3. **Open deferrals.** The runner supplies them in the session's arguments.
4. **Clean commits.** The plan file has no uncommitted changes and neither repo's index holds
   staged work, so no closing commit carries other work.

The session asks only when a check needs your word: to close without a whole-plan audit or with no
step landed or to archive with open deferrals. The first split peer to close names the shared
folder after the plan the split came from, and asks for a name only when the plan's decisions name
no such plan. Nobody can answer during an unattended run, so the session fails with the question
and the runner prints a `Resume:` command.

For a shipped plan, the session also reviews any split records that call for a plan. When the
landed redesign resolved the recorded problem and the file should stay whole, the session records
`fine` at its new line count. If a separate split is still needed, it stays on the retry list.

The session clears the plan's refactor backlog rows through `pnpm sweep done --plan <stem>`,
moves the plan, rewrites links to it and writes each repo's `<stem>/closed` commit. It deletes
nothing. An aborted plan skips the audit checks and keeps its backlog rows.

The round-data files are the one part the runner does itself. Once the session has moved the plan,
the runner moves `<stem>-plan-rounds.json` and `<stem>-impl-rounds.json` from
`../plan-evidence/active/` into the plan's archive folder and commits them as a second
`<stem>/closed` record, because it cannot see whether a session remembered them. It then moves every
other round file of the plan, reports, handoffs, rulings, watches, logs and yield reports included,
from `../plan-evidence/active/` into `../plan-evidence/archive/<stem>/` and prints how many it
moved. The command's evidence commit takes the move. A plan whose stem extends this one keeps its
files.

## Output

1. **The archive.** A shipped plan moves to `../plan/archive/<name>/` with its round-data files. An
   aborted plan moves under `../plan/archive/aborted/` with a `README.md` holding the reason.
2. **Closing commits.** The plan repo's `<stem>/closed` archive commit, the runner's
   `<stem>/closed` commit of the round-data files when the plan had any, Repo Edu's empty
   `<stem>/closed` commit when Repo Edu hosted a landed step and, before it, a `chore(sweep)` commit
   when a committed backlog row named the plan. The runner prints `Committed <sha>: <subject>` for
   its own commit.
3. **The close log** `<stem>-close.<tag>.log`, written in `../plan-evidence/active/` and moved
   with the plan's other round files into `../plan-evidence/archive/<stem>/` once the close
   finishes. A close that stops first leaves it in `../plan-evidence/active/` until the rerun
   finishes the close.

A close session that finishes with the plan still in `../plan/active/` fails, because the move is
the close. A finished session whose plan the runner cannot find once under `../plan/archive/` fails
too, because the round data then has no folder to join, as does a finished session whose archive
move `HEAD` does not hold yet (keeping round data and evidence files untouched).

## Refuses when

The runner prints `audit-round: <reason>` and starts no session. The empty abort reason in item 4 is
a refusal from the argument parser, which prints its own `error:` line without that prefix. An
argument refusal exits with status 2 and any other with status 1.

1. **The plan has no ready marker and no `--aborted` was given.** `<stem>.md has no ready marker.
   Run pnpm audit-round ready first, or close it with --aborted <reason>.`
2. **The plan is archived and no round data of it is left in `../plan-evidence/active/`.**
   `No active plan named <stem> at <active folder>. An archived plan is already closed.` When round
   data is left, the command instead moves and commits it without starting a session, which is how a
   close finishes after you answered in a resumed session.
3. **The plan's move into the archive has no commit yet.** `The move of <stem> to <archive path>
   has no commit yet. Let its close session finish, then run the close again.` The resumed session
   is still working, so the runner moves nothing.
4. **The abort reason is empty**, or the stem is a path.

## Stop and recovery

1. **The close needs your answer.** It asks, for example, to close without a whole-plan audit or to
   archive with open deferrals. The session fails with the question and the runner prints a
   `Resume:` command. Run it and answer in that session. The resumed session moves the plan but the
   runner is no longer there to move the round data, so run `pnpm audit-round close <stem>` again
   once that session has committed the move: it finds the archived plan and the leftover data, moves
   and commits the data and starts no session.
2. **A close action fails.** Fix the outside problem it names, such as uncommitted plan changes or
   staged work, then run the printed `Resume:` command, or the same close command when none was
   printed. See [Recover a run](/repo-edu/tooling/recover-run/).
