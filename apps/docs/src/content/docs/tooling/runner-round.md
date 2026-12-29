---
title: round and round-commits
description: Run one audit round or series on a plan scope or commit set
---

Use `pnpm audit-round round` to audit a plan or its steps. Use `pnpm audit-round round-commits`
to audit Git commits. Both run the audit, vet, rebuttal, ruler, optional merge (when two or more
reports hold findings) and fix sequence. The runner's series rules decide whether an automatic
series ends or which listed auditors read next, while `--auditor` runs one round on one chosen
auditor.

| Fact | Detail |
| --- | --- |
| Runs in | A terminal at the Repo Edu or plan checkout root; arguments mean the same from either |
| Owners | `tools/audit-round/references/commands.md` and `tools/audit-round/src/command.ts` own both commands. The workflows under `.agents/skills/` and `../plan/.agents/skills/` own each phase |

## Usage

```text
pnpm audit-round round                                 use the plan pnpm audit-round plan prints
pnpm audit-round round <stem>                          audit the stage the plan's history selects
pnpm audit-round round <stem> plan                     audit the plan document whatever has landed
pnpm audit-round round <stem> <step>|<first>-<last>    audit implemented steps
pnpm audit-round round <stem> 2,3-5,6-7                one automatic series per scope, in order
pnpm audit-round round <stem> --fast                   use the first listed auditor and first eligible vetter
pnpm audit-round round <stem> --auditor <selection>    run one round on this auditor
pnpm audit-round round <stem> --no-watch               skip the trajectory glance and watch
pnpm audit-round round <stem> --verbose                also show assistant tool calls
pnpm audit-round round <stem> --plain                  keep full terminal output without attaching to the viewer
pnpm audit-round round -h                              show plan audit help

pnpm audit-round round-commits <commits>               audit commits from Repo Edu
pnpm audit-round round-commits [<commits>] plan@<commits>
                                                       include commits from the plan repo
pnpm audit-round round-commits -h                      show commit audit help
```

```text
pnpm audit-round round tooling-help-pages 3-5
pnpm audit-round round tooling-help-pages 3 --auditor atx
pnpm audit-round round-commits HEAD plan@HEAD
pnpm audit-round round-commits HEAD-2..HEAD
```

Both commands accept `--fast`, `--auditor`, `-v` or `--verbose` and `--plain`. Select an
auditor by name (`claude`, `codex` or `gemini`) or by tag. The vendor letters are `a`, `o` and `g`
respectively. A tag can also specify the base or top model (`b` or `t`) and effort (`l`, `m`, `h` or
`x`). Omitted fields use that assistant's defaults in `tools/audit-round/settings.json`. For
example, `--auditor gbx` selects the Gemini base model at xhigh effort. A top-tier tag requires a
configured top model. The tracked Gemini settings specify only a base model, `gemini-4-neon`.
`--auditor` accepts one selection and runs one round.

## Behaviour

### Targets

1. **A plan stem alone** runs the audit its history calls for. Before any step lands it is a
   planning audit of the plan document. Once every listed share has landed and each hosting repo's
   `implemented` marker follows its newest hosted step, it runs each `Audit ranges:` scope in order,
   then the full listed range; a sentence listing only the full range runs that range once. When
   one of those ranges met a stop that needs the user (a failed, interrupted or ruling-waiting
   round, a red watch, a plan phase change or a stopped chained deferral round), the rerun starts
   at that range and does not audit the ranges before it again. The full range at the end still
   reads every step.
2. **The word `plan`** selects the planning audit whatever has landed, for a plan edited after
   ready. It continues the plan's `-plan-audit` series.
3. **A step or range** selects an implementation audit of those steps. A list of scopes runs one
   automatic series per scope, each on its own target and files.
4. **`round` with no target** takes the active plan with the newest stem commit in either repo,
   as if named alone.
5. **`round-commits` requires commit references.** For each repo, supply a commit ID, `HEAD`,
   `HEAD-<n>`, a list of references or one inclusive `<from>..<to>` range. Prefix the first
   plan-repo reference with `plan@`. Earlier references belong to Repo Edu and the rest belong
   to the plan repo. Ordinary `round-commits` runs skip the glance and watch (only seed-try build
   chains run their own per-chain glance and watch).

The first line of every round names the target it resolved.

### Phases of a round

1. **Audit.** Each due listed auditor reads the target side by side (or one auditor runs on a
   single-lane re-read, `--fast` or `--auditor`) and reports findings.
2. **Vet.** Each non-empty report's vetters check its findings side by side. On implementation
   targets, the runner removes the auditing assistant when it appears in
   `implementationSelfVetExclusions`. An empty panel stops the round before startup. With
   `--fast`, only the first eligible vetter runs.
3. **Rebuttal.** For each report with any non-accept verdict, a new session on that audit's model
   and effort answers every vetter's revisions, drops and ruling items for that report. It is
   skipped when every vetter accepts every finding.
4. **Ruler.** When a report's rebuttal contests a vetter's verdict, or two vetters of its panel
   give different verdicts, on a finding whose highest grade from the audit report or any vetter is
   C or D, a new session names the winner of each such dispute. It runs on the `ruler` selection of
   the target work class's audit level in `tools/audit-round/settings.json` and opens every source
   it cites; the runner sends it back once when its report names a source its session did not open.
   It is skipped when no such dispute exists.
5. **Merge.** On a multi-auditor round where two or more reports hold findings, one fresh
   read-only session on the target audit level's `merger` joins findings naming the same cause into
   one numbered list (`-5-merge.<tag>.md`), dropping nothing and naming no user questions. When
   only one report holds findings, no merge runs.
6. **Fix.** One fixer applies the agreed corrections (from the merged list when a merge ran, or from
   the sole non-empty report) and lands the record. A planning round and a commit audit of plan-repo
   commits alone fix on `planningAudit.fixer` in `tools/audit-round/settings.json`. An
   implementation round fixes on the plan's assigned coder. A seed try uses the build's coder for
   its fixes. The hook opens each fix with `<seed>/try-<n>-build-<i>-audit`. Other commit audits
   with Repo Edu commits use the first `coders` entry. Their fixes open with the series label, as in
   `commit-804833/commit-audit abx pruning-low c3 docs(audit-round): …`. Before the fix starts, the
   runner asks you once for every question the reviews leave. These are the winner of each dispute
   on a finding whose highest grade is A or B (per disputed finding when a merged entry's disputed
   findings had different vet panels), each referral no review disputes, each open choice the ruler
   states and, on a merged round, any fault kept by one report's review and dropped by another's.
   [Stop and recovery](#stop-and-recovery) item 1 says how you answer. The fix starts with your
   answers. It stops for your ruling only on a decision it meets in its own work. The fix applies
   the ruler's winners without judging them again (unless superseded by your winner or keep-and-drop
   choice). Two revisions the rebuttal agrees with both do not stop the round; the fix picks one.
7. **Glance and watch.** After a finished plan round (or a seed-try build-chain round) with
   findings, the glance decides from the commit record whether a trajectory watch is due, and a due
   watch writes its grade. The watch runs on the `watch` selection of the target work class's audit
   level in `tools/audit-round/settings.json` (seed-try chains borrow `implementationAudit.watch`),
   so planning and implementation rounds may use different ones. Ordinary `round-commits` runs and
   `file-audit run` skip both glance and watch.
8. **Series decision.** In an automatic series the runner reads retained data and bounded commit
   evidence, then ends the series or names the next round's listed auditors without starting an
   assistant.

When every audit report is empty, the round skips vet, rebuttal, ruler, merge, fix, glance and
watch. The runner lands its empty
`clean` record directly, once, in the sole judged repo or in Repo Edu when both repos were judged
(carrying the tag of the first listed auditor that ran and naming every audit in its commit model
record on a clean multi-auditor round).
A commit audit's clean record uses the same opening as its fixes, as in
`commit-83bde0+3095d1/commit-audit obx clean: …`, so the log shows that the audit ran. It joins no
later round's commits, because it changes no file. An automatic series still applies its decision
rules.

### Series

1. **Automatic series**, without `--auditor`. Planning targets and plan-only commit targets use
   `planningAudit.auditors`. Implementation targets and any commit target with a Repo Edu group use
   `implementationAudit.auditors`. With `--fast`, only the first entry counts, so a fast series
   runs one lane (and a chained planning round uses the first planning auditor). A series opens
   with every listed auditor without a current read, side by side in list order, so a rerun after a
   failed round continues where the series stood; when every listed auditor already has a current
   read, every listed auditor opens side by side. After each round that is not red, the runner
   applies three rules, unless a request from the viewer to stop after the current round prevents a
   post-round planning round for an open plan correction. In that case the open correction waits for
   the rerun and the implementation round receives no series answer. A listed auditor's read is
   current only after the latest init, settle,
   reopen, plan step or plan edit outside a round, and after that auditor's own latest real-bug fix
   on the scope (where a kept merged entry of real-bug tier counts as a real bug for every auditor
   with a finding joined in it, leaving other listed auditors current). Each listed auditor needs
   its own current read, so two models or efforts of one assistant are two readers. Once every
   listed auditor has a current read, widening follows the retained settling recommendation (a
   clean widening round with several lanes answers settle only when every line says settle, and any
   `keep open` line answers stop and is printed), detailing answers ready before the ready marker
   and every other series answers stop. Otherwise every listed auditor without a current read reads
   in the next round side by side in list order, so after a round with a real bug only the
   bug-finders re-read. `maximumAutomaticRounds` in the settings caps the series, counting its
   first round.
2. **Scope list.** Each scope runs its own automatic series in list order. A runner stop or the
   maximum ends only that scope.
3. **Explicit auditor**, with `--auditor`. One round runs on the chosen auditor, including with
   `--fast`, with no automatic series decision. If the target's newest round stopped early with kept
   audit reports, the call finishes that round as its one round; running the command again runs the
   chosen auditor.

A settle or ready answer ends the series and prints the `settle` or `ready` command to run; the
plan itself is left unchanged for your call. A commit series' later rounds read the original commits
plus the fixes landed so far. When a commit series completes, its files move to
`../plan-evidence/commits/<commit-label>/`, and a later audit of the same commits moves them back,
as [Find round outputs](/repo-edu/tooling/find-round-outputs/#what-remains) describes.

### Deferrals

Before an automatic implementation series, and again after each finished implementation-audit round,
the runner checks for an open deferral into the plan repo. When one exists and the series would
continue to its decision, it chains one planning round for those deferrals on the default entry
from `planningAudit.auditors`, including that entry's model and effort. That round does not count
against the series maximum. If you asked in the viewer to stop after the current round, the runner
withholds that post-round planning round: the open correction waits for the rerun and the
implementation round receives no series answer. Each plan-scoped implementation audit also receives
the open deferrals into Repo Edu. Every automatic series ending prints the remaining open deferrals
or says there are none.

### Replay the rules

`pnpm audit-round replay` applies the same decision function to every retained automatic-series
answer. It prints the computed answer, stored answer and next round's findings, followed by ordinary
totals and the fixed Baseline totals. A stored one-auditor answer from a sequential series matches
a computed auditor set when the set holds that entry, and a stored auditor list matches when both
lists agree in order. It reads each commit series where it lives, live or archived.
It starts no assistant and writes nothing. Use its output when
considering a change to the rules in `../plan/STOP-CONDITIONS.md`.

## Output

All files live in `../plan-evidence/active/`:

1. **Every round** claims `<target>-<round>-0-claim.md` and writes its transcript
   `<target>-<round>-1-round.<tag>.md` (or tagless `-1-round.md` on a multi-auditor round) with a
   log beside it.
2. **The audit, vet, rebuttal, ruler and merge reports** stay as `-2-audit`, `-3-vet`,
   `-4-rebut` and `-6-rule` files (with `-<i>` per lane on multi-auditor rounds), plus `-5-merge`
   without a lane index when a merge runs, after the fix, a ruling or a clean audit, until the
   close moves them.
3. **A fix's own ruling**, on a decision the fix meets in its own work, adds
   `-7-ruling.<tag>.md`. The questions the runner asks before the fix add no file. **A due watch**
   adds `-9-watch.<tag>.md`.
4. **Round data** goes to `<stem>-plan-rounds.json` or `<stem>-impl-rounds.json` for a plan target
   and to `<commit-label>-rounds.json` for a commit target.

A finished fix lands its local records only in the judged repos whose files took accepted findings.
A finding whose correction belongs outside the judged repo set is carried as a deferral record in
the sole judged repo. A repo gets no record just because it was judged. The target is
`<stem>-plan-audit`, `<stem>-impl-audit-<a>..<b>` or `commit-<label>`. See
[Find round outputs](/repo-edu/tooling/find-round-outputs/) for every order number.

## Refuses when

The runner prints `audit-round: <reason>` before it claims a round. A refusal from the argument
parser prints its own `error:` line without that prefix. An argument refusal exits with status 2
and any other with status 1.

1. **The scope is malformed.** A step scope is a positive number or an increasing range, and the
   word `plan` joins no list.
2. **A step scope names a plan with no landed step.** `No step of <stem> has landed, so it has no
   implementation to audit.` Name the plan alone for a planning round.
3. **A bare plan is mid-implementation.** `<stem> is still being implemented.` The message names
   pending steps per repo and each missing or stale marker. Name a landed step scope instead.
4. **The plan is archived, missing or given as a path.**
5. **No commit holds the plan file of a planning round.** `<file> has no commit, so a planning
   round cannot start. Commit it first as <stem>/init <tag>: <sentence>.`
   [Two ways to start](/repo-edu/tooling/plan-lifecycle/#two-ways-to-start) says who makes that
   commit.
6. **A commit reference names no commit, or a range is not an increasing ancestry range.**
7. **Options conflict.** A scope list cannot run with `--auditor`, which runs one round on one
   scope.

## Stop and recovery

1. **The round needs your answer.** Before the fix starts, the runner asks once for every serious
   contest or split (per disputed finding when a merged entry's disputed findings had different vet
   panels), every referral no review disputes, every open choice the ruler states and, on a merged
   round, any fault kept by one report's review and dropped by another's. A fix asks again only for
   a decision it meets in its own work, in a ruling file. The terminal prints a notice and, on
   macOS, shows a dialog window that stays until you click OK. The notice names the round, the
   ruling file when there is one, the round's reports before a fix, the findings that need a winner
   or a choice, the winner words with the round's vetter tags (or per finding when panels differ),
   which reviewed roles use the fix's model (the auditor or each matching auditor position on a
   merged round, a matching panel vetter named by its tag, both when the same model and effort fill
   both roles, or neither) and the command for each app. Type `/ruling <stem>` in Claude or
   Antigravity or `$ruling <stem>` in Codex. The terminal reads no answer. For each serious contest
   or split you name `report`, the tags of the vetters that were right or `neither` with a one-line
   reason. For each referral, open choice or merged keep-and-drop disagreement you give your choice.
   Ctrl-C in the terminal keeps the round's files, prints the command that continues the round and
   ends the series. See [Answer a ruling](/repo-edu/tooling/answer-ruling/).
2. **A phase fails.** Fix the outside problem the failure names, then run the printed `Rerun:`
   command. The runner continues from the saved audit result when its report
   still exists. It starts a fresh session for each report phase still needed.
   See [Recover a run](/repo-edu/tooling/recover-run/).
3. **The watch grades the episode red.** The series stops before another round. Read the watch and
   act on it first.
4. **A fix changed the plan's phase.** The round finishes without a series decision and the series
   ends. Rerun against the plan's new phase.

A failure, an unanswered ruling, a red watch or a phase change also ends a scope list and names the
scopes that did not run.
