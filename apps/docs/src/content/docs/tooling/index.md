---
title: Tooling Guide
description: Choose the planning, audit or maintenance command that fits the work in front of you
---

Use this guide to choose the planning, audit or maintenance command for the work in front of you.

Runner commands beginning with `pnpm audit-round` work from either the Repo Edu or plan checkout.
Start the standing local web viewer with [`pnpm audit-round:ui`](/repo-edu/tooling/viewer/) so
long-running commands (`run`, `init`, `round`, `round-commits`, `implement`, `close`, `split` except
`split print`, `file-audit run` and `file-audit build`) attach automatically and keep terminal
output to short milestones; pass `--plain` to keep full terminal output instead.
For shared chat tools, type `/<name>` in Claude or Antigravity and `$<name>` in Codex.
The `/refactor` command is specific to Claude.

## What is the life of a plan?

1. **Init.** Start a plan directly in a chat or turn requirements into a committed plan with
   [`run`](/repo-edu/tooling/full-plan-run/) or [`init`](/repo-edu/tooling/init/).
   [Two ways to start](/repo-edu/tooling/plan-lifecycle/#two-ways-to-start) compares where each
   starting file lives and who commits it.
2. **Widen.** Challenge the plan's problem and shape while its filename ends in `-widen`.
3. **Settle.** Record that the shape is fixed and remove `-widen` from the filename.
4. **Detail.** Complete the decisions, steps and checks that implementation needs.
5. **Ready.** Record that the plan may be implemented and assign its coder.
6. **Implement.** Run one fresh implementer for each plan step and commit each hosting-repository
   share.
7. **Audit the implementation.** Check the finished step ranges, vet findings and apply accepted
   corrections.
8. **Close.** Move the finished plan and its round records into the archive.

## What do the guide's terms mean?

The [glossary](/repo-edu/tooling/glossary/) defines every word of the rounds and the runner.

- **Stem:** the plan filename without `.md` and without the optional `-widen` ending.

## Which command fits my situation?

### Plan stages

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want to start or reopen a plan | Give the start or reopen instruction in the plan checkout | A planning document whose open shape can be audited |
| I want independent designs turned into one committed `init` plan from requirements files | [`pnpm audit-round init <stem>`](/repo-edu/tooling/init/) | Independent designs saved together, then one fresh picker chooses, completes and commits `active/<stem>-widen.md` or `active/<stem>.md` (or stops on an unresolved product choice) |
| I want to settle a plan's shape | [`pnpm audit-round settle [stem]`](/repo-edu/tooling/settle/) | The widening filename is changed to its settled name; the command starts no assistant |
| I want to mark a detailed plan ready | [`pnpm audit-round ready [stem]`](/repo-edu/tooling/ready/) | The ready marker records your call and assigns the next coder |
| I want to go from requirements or an active plan through close | [`pnpm audit-round run <stem>`](/repo-edu/tooling/full-plan-run/) | The runner creates a plan when needed and continues from its current stage. Repeat the command after a stop |
| I want to close a finished plan | [`/close [stem]`](/repo-edu/tooling/close/) or [`pnpm audit-round close [stem]`](/repo-edu/tooling/runner-close/) | The plan and its round data move to the archive; the command asks before closing with an open decision |
| I want to archive an abandoned plan | [`/close aborted [stem]`](/repo-edu/tooling/close/) or [`pnpm audit-round close <stem> --aborted "<reason>"`](/repo-edu/tooling/runner-close/) | The abandoned episode and its reason move to the archive |

### Audits

For straightforward work, add `--fast` to `run`, `round` or `round-commits`.
Each automatic series uses one listed auditor. The first eligible vetter checks its findings.

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want a plan checked and settled corrections applied | [`pnpm audit-round round <stem>`](/repo-edu/tooling/runner-round/) | Audit findings, an independent vet, any rebuttal and ruler, and the fix |
| I want a plan checked after a step has landed | [`pnpm audit-round round <stem> plan`](/repo-edu/tooling/runner-round/) | A planning round that treats landed steps as fixed inputs |
| I want to check implemented steps | [`pnpm audit-round round <stem> <n\|a-b>`](/repo-edu/tooling/runner-round/) | Coverage and findings for that step range, followed by any auditor the fixed series rules require |
| I want to replay the automatic-series rules | [`pnpm audit-round replay`](/repo-edu/tooling/runner-round/#replay-the-rules) | Computed and stored answers, the next round's findings and totals; nothing is written |
| I want to check every range of a finished plan | [`pnpm audit-round round <stem>`](/repo-edu/tooling/runner-round/) | One series for each range in the plan, followed by a series over the full range |
| I want to check several ranges in one sitting | [`pnpm audit-round round <stem> 2,3-5,6-7`](/repo-edu/tooling/runner-round/) | One series per scope in list order |
| I want to check work outside a plan | [`pnpm audit-round round-commits <commits>`](/repo-edu/tooling/runner-round/) | A series over the named commits and any fixes it lands |
| I want to check a round's trajectory | [`/watch [stem\|commit]`](/repo-edu/tooling/watch/) | A grounded green, amber or red judgement; you decide the response |
| I want to compare the recorded auditors, vetters and coders | [`pnpm audit-round models`](/repo-edu/tooling/models/) | Non-excluded `xhigh` auditor and vetter comparisons, vetter times, later rulings and a coder recommendation when the records clearly support one. Pass `--all-models` for excluded models and all efforts, and `--winners` to see who won each ruling. |
| I want to record a later ruling on an audit finding | [`pnpm audit-round disprove ...`](/repo-edu/tooling/disprove/) | Record whether the finding was wrong, stood as written or needed one vetter's revision, or which vetters were right |

### Implementation

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want to implement a ready plan | [`pnpm audit-round implement <stem> [scope]`](/repo-edu/tooling/implement/) | One fresh implementer per remaining step, checked commits and completion markers |
| I want to see which plan an omitted stem selects | [`pnpm audit-round plan`](/repo-edu/tooling/plan/) | The active plan with the newest stem commit; nothing is written |

### Waiting and recovery

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want to watch concurrent runs in one browser tab | [`pnpm audit-round:ui`](/repo-edu/tooling/viewer/) | One standing local viewer at `http://127.0.0.1:4317` that receives live streams from attached terminal runs |
| The runner is waiting for a ruling | [`/ruling [stem]`](/repo-edu/tooling/answer-ruling/) in Claude or Antigravity, or `$ruling [stem]` in Codex | The chat explains what is open and sends your confirmed answer. The fix starts or the same session resumes |
| A phase failed or I left without replying | [Follow the recovery](/repo-edu/tooling/recover-run/) printed by the runner | The rerun uses saved round results and their reports. An implementer or close resumes its session. |

### Source upkeep

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want to inspect growing source files | [`/sweep`](/repo-edu/tooling/sweep/) in Repo Edu | One file and a proposed verdict; you choose whether to record, plan or refactor it |
| I want to work through flagged refactors | Claude [`/refactor`](/repo-edu/tooling/refactor/) in Repo Edu | The backlog head and whether its refactor needs a plan; work starts only after your answer |
| I want to see which large source files are due for a split | [`pnpm audit-round split print next [n]`](/repo-edu/tooling/split/) | The `n` biggest due files and their line counts (default 1); starts no session and writes nothing. |
| I want to see which files a split left blocked or with failed checks | [`pnpm audit-round split print next-retry [n]`](/repo-edu/tooling/split/) | The `n` biggest files that wait for a retry, with their line counts and recorded results (default 1); starts no session and writes nothing. A report on the due files counts them too. |
| I removed what stopped a split and want to try those files again | [`pnpm audit-round split run next-retry [n]`](/repo-edu/tooling/split/) | Splits up to `n` waiting files in sequence (default 1), as `split run next` does for due files. `next-retry` stands in for `next` in every split command. |
| I want to split the biggest due files one after another | [`pnpm audit-round split run next [n]`](/repo-edu/tooling/split/) | Splits up to `n` due files in sequence (default 1). Ends with one entry per file that reached a result, a line that counts the files taken by result and a line with the run time and its average per file. After a failed session, all three follow that split's failure lines. Run one call at a time: two calls at once repeat each other's work. |
| I want one large file split into smaller files | [`pnpm audit-round split run <file>`](/repo-edu/tooling/split/) | One call compares designs and carries out the chosen moves. You get a checked split commit or the reason the file stayed whole. |
| I want designs for splitting a file or the biggest due file | [`pnpm audit-round split design (<file> \| next)`](/repo-edu/tooling/split/) | Numbered designs and the command to pick from them; changes no code and leaves the file due. `--models` names the designers for one call. |
| I want to compare saved designs | [`pnpm audit-round split pick (<file> \| next) <number>...`](/repo-edu/tooling/split/) | The choice and its reasons, with the command to apply the chosen design. Changes no code and records nothing. `--model` names the picker for one call. |
| I want to know whether the move tool accepts a saved design | [`pnpm audit-round split try (<file> \| next) <number>`](/repo-edu/tooling/split/) | `clean`, or `refused` or `changed` with the tool's reason. Starts no session, changes no code and records nothing. |
| I want to use a saved design | [`pnpm audit-round split apply (<file> \| next) <number>`](/repo-edu/tooling/split/) | Applies the file's saved design with that number. A no-split design gives its saved reason. |
| I want to audit standing source files for serious faults | [`pnpm audit-round file-audit run next [n] [--area <area>]`](/repo-edu/tooling/file-audit/) | Audits due files, fixes findings that need no plan and stores redesigns as seeds. Limit the list with an area ID or prefix. Both `run next` and `print next` skip `fileAudit.excludedAreas`. [After a file audit](/repo-edu/tooling/file-audit/#after-a-file-audit) lists your next steps. |
| I want to audit or re-audit one standing source file | [`pnpm audit-round file-audit run <file>`](/repo-edu/tooling/file-audit/) | Runs one file audit on the named file and replaces any earlier record. Continues a stopped file audit only when every auditor finished its audit and kept its audit report on disk, and opens a new round on that file otherwise; refuses the rerun on a stopped parallel round that already landed a fix commit if a required report is missing or the vet panel changed. |
| I want coders to try fixing a stored seed side by side before opening a plan | [`pnpm audit-round file-audit build <seed>`](/repo-edu/tooling/file-audit/#trying-seeds-before-opening-a-plan) | Runs each coder on a separate branch in `repo-edu-tries` and prints one report. [Push `main` in GitKraken](/repo-edu/tooling/file-audit/#keeping-builds-on-github) to include every archived build in future clones. |
| I want to try the next seeds | [`pnpm audit-round file-audit build next [n]`](/repo-edu/tooling/file-audit/#trying-several-seeds) | Continues unfinished tries before trying new seeds, up to `n` in total (default 1). |
| I want to see which builds still need a decision | [`pnpm audit-round file-audit print pending`](/repo-edu/tooling/file-audit/#deciding-which-builds-to-keep) | Shows the same list as the end of `build` and `keep`, oldest first, with each report path and the commands to keep a chain or pass. |
| I want to keep none of the builds | [`pnpm audit-round file-audit pass <seed>`](/repo-edu/tooling/file-audit/#deciding-which-builds-to-keep) | Stops reminders for this try and leaves the seed open. |
| I want to land one coder's seed-try chain in Repo Edu, finished or stopped | [`pnpm audit-round file-audit keep <seed> <coder>`](/repo-edu/tooling/file-audit/#keeping-one-chain) | Fetches the chosen chain from `repo-edu-tries` and applies its commits in order with their messages. Archives all builds before removing the working folders and local build branches. |
| I want to record that other commits fixed a stored seed | [`pnpm audit-round file-audit fixed <seed> <commit>...`](/repo-edu/tooling/file-audit/#marking-a-seed-as-fixed) | Stores the named Repo Edu commits as the seed's fix, so `file-audit print` shows it as fixed. Running it again replaces the list. Starts no session and runs no checks. |
| I want to see which areas I can select or exclude | [`pnpm audit-round file-audit print areas`](/repo-edu/tooling/file-audit/#choosing-areas) | Lists all primary and cover area IDs in alphabetical order, one per line. |
| I want to see which files a file audit would take next | [`pnpm audit-round file-audit print next [n] [--area <area>]`](/repo-edu/tooling/file-audit/) | Lists up to `n` due files with their area, role and line count; starts no session and writes nothing. |
| I want to choose a seed to work on | [`pnpm audit-round file-audit print seeds [n] [--all]`](/repo-edu/tooling/file-audit/#reading-seeds-and-counts) | Lists open seeds in tier, rarity and name order without tables or try reports. Add `--all` to include fixed seeds. Give `n` to limit the list. |
| I want to see stored redesign seeds, the per-auditor table, the two-auditor missed-faults estimate, try reports and a comparison of coders | [`pnpm audit-round file-audit print`](/repo-edu/tooling/file-audit/#reading-seeds-and-counts) | Lists every seed with its state, counts per primary area, open and fixed seed totals, one table per auditor with a two-auditor missed-faults estimate, each seed's current try report and one table comparing coders. Starts no session and writes nothing. |

### Chat helpers

| Your situation | What to run | What you see and decide |
| --- | --- | --- |
| I want a plain-words read of a plan | [`/brief-plan [chat\|file] [stem]`](/repo-edu/tooling/brief-plan/) | A reading of the plan, in chat by default; no audit or plan change |
| I want the last reply explained more clearly | [`/rewrite`](/repo-edu/tooling/chat-helpers/#rewrite) | New wording of the selected reply; its judgements stay intact |
| I want to judge whether a plan is worth its complexity | [`/yield <plan.md>`](/repo-edu/tooling/yield/#yield) in the plan checkout | Ratings grouped by yield-to-complexity ratio; no plan edit without your instruction |
| I want plain words throughout this chat | [`/simple [prompt]`](/repo-edu/tooling/chat-helpers/#simple) | The plain-language requirement applies to chat and files for that session |

## How do I check my chat setup?

Antigravity reads the plan checkout's `home/agents/skills/` folder through
`~/.gemini/config/skills.json`. Codex can load the same skills through links under
`~/.agents/skills/`. In both apps, type the command explicitly to start `close`, `ruling`,
`simple`, `sweep` or `watch`.

For a hand-run commit, **Commit Model Record** in Repo Edu's `CLAUDE.md` links the model and effort
lookup for each app. Antigravity finds the settings in the current conversation's latest planner
response. Run `pnpm check-links` from either checkout to check installed links, including
`~/.gemini/AGENTS.md`, the skills configuration and the `agy` settings. The search skips
conversation directories named `brain`.

## What owns this page?

This page mirrors the runner's command reference in `tools/audit-round/references/commands.md` and
the launchers under `../plan/home/claude/commands/` and `../plan/home/agents/skills/`.
