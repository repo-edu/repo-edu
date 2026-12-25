---
title: pnpm audit-round implement
description: Implement ready plan steps with one assigned-coder implementer per step
---

`pnpm audit-round implement` lands a ready plan's remaining steps in order, one fresh implementer
per step on the plan's assigned coder, and stops there instead of going on to the implementation
audits and the close as the full run does.

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root; each implementer works in the repos its step names |
| Owners | `tools/audit-round/references/commands.md` and `tools/audit-round/src/implement.ts` own the command. `.agents/skills/implement/references/workflow.md` owns the implementer |

## Usage

```text
pnpm audit-round implement <stem>                           implement every pending step
pnpm audit-round implement <stem> <step>                    implement one step if it is pending
pnpm audit-round implement <stem> <first>-<last>            implement the pending steps in a range
pnpm audit-round implement <stem> [scope] -v | --verbose    also show implementer tool calls
pnpm audit-round implement <stem> [scope] --plain           keep full terminal output without attaching to the viewer
pnpm audit-round implement <stem> [scope] --resume <step>:<session-id>
                                                            resume the failed implementer it printed
pnpm audit-round implement -h | --help                      show the command's help
```

## Behaviour

The command needs an active plan whose `ready` marker assigns a coder. It reads the plan's
**Implementation plan** steps and their hosting sentences, then scans each hosting repo's history on
its own for the step commits already landed. A step hosted in both repos has two shares, one per
repo.

For each selected step that still has a missing share, in step order, it starts one fresh
implementer on the assigned coder's model release and effort. It resolves the release once, when the
command starts. The implementer reads the whole plan and the owning repos' instructions, implements
the step, runs the step's checks and commits one share per hosting repo. After each implementer the
runner checks the landed share subjects before it starts the next step. A step whose shares have all
landed is skipped.

If a fault blocks a required check, the implementer makes the smallest complete repair when the
evidence settles the intended behaviour. This includes faults that predate the step. The
implementer explains the repair in the step commit without asking you for a ruling. Other
unrelated work stays untouched.

Once every share a repo hosts has landed, the runner writes that repo's current `implemented`
marker, carrying the coder's model record and capability tag.

An implementer that needs a product decision writes a ruling, and the runner waits for your reply.
It prints a notice and, on macOS, shows a dialog window that stays until you click OK. You answer in
a Claude or Antigravity chat with `/ruling <stem>` or a Codex chat with `$ruling <stem>`. Your reply
resumes the same implementer session. Time spent waiting is not counted as implementation time.

`--resume` takes only the value the runner printed after a failure. The resumed session first reads
Git and the worktrees, because the failed turn may have left uncommitted work or landed a share. The
runner uses the session only while that step is selected and still pending; otherwise it prints that
the session stays unused. Fresh implementers then take the remaining pending steps.

## Output

1. **Step commits.** One checked `<stem>/impl-<n>` commit in each repo that hosts the step.
2. **Markers.** Each repo's `<stem>/implemented` marker once all its shares have landed.
3. **A transcript and log per started step** in `../plan-evidence/active/`. Open
   `<stem>-impl-<step>-implement.md` to read the implementer's commentary, ruling replies and final
   summary. The matching `.log` holds the prompt and tool calls. A recovery appends to both files.
4. **A ruling** at `../plan-evidence/active/<stem>-impl-<step>-implement-ruling.<tag>.md` while an
   implementer waits for your answer.

## Refuses when

The runner prints `audit-round: <reason>` and starts no implementer. An argument refusal exits with
status 2 and any other with status 1.

1. **The plan has no ready marker.** `<stem>.md has no ready marker. Run pnpm audit-round ready
   first, or close it with --aborted <reason>.`
2. **The ready marker assigns no coder.** `<stem> has a ready marker without a coder assignment.`
3. **The scope is malformed or runs past the last step.** `<stem> has <n> implementation steps;
   scope <scope> ends at step <m>.`
4. **No active plan has the stem**, or the stem is a path.

## Stop and recovery

A failed implementer, an unanswered ruling or a missing landed share stops the command before the
next step. The runner never retries an implementer on its own.

1. **An implementer needs a ruling.** Type the command in the notice for your chat. Use
   `/ruling <stem>` in Claude or Antigravity or `$ruling <stem>` in Codex. Ctrl-C in the terminal
   prints the implementer's recovery command. Answer in that session, then run the runner again. See
   [Answer a ruling](/repo-edu/tooling/answer-ruling/).
2. **An implementer failed or landed no share.** Fix any outside problem the failure names, then run
   the printed command. It repeats the command you typed, `-v` and `--plain` included, with
   `--resume <step>:<id>`. A failure without a known session prints no command; run the same command
   again and a fresh implementer takes the step. See
   [Recover a run](/repo-edu/tooling/recover-run/).
