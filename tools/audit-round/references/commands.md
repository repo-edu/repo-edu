# Commands

`command.ts` owns the command grammar, startup and final reporting.

- The first word selects a subcommand. `run` takes the plan stem so Commander can report an
  unknown command before checking its arguments or options.
- Options belong to their subcommand and follow its name. Each command's `-h` prints its help.
  A bare command line prints the top-level help, a bare `split` prints the split help and a bare
  `file-audit` prints the file-audit help. All three exit successfully.

| Command | Purpose | Help |
| --- | --- | --- |
| [`run`](#the-run) | Start from requirements or an active plan and continue through close | Listed |
| [`round`](#round) | Audit a plan or its steps | Listed |
| [`round-commits`](targets-and-files.md#commit-targets) | Audit a set of Git commits | Listed |
| [`init`](#init) | Turn a topic's requirements files into one committed `init` plan | Listed |
| [`settle`](#settle) | Record the user's settle call | Listed |
| [`ready`](#ready) | Record the user's ready call and assign the coder | Listed |
| [`implement`](#implement) | Implement the pending steps of a ready plan | Listed |
| [`close`](#close) | Close a plan's loop | Listed |
| [`split`](#split) | Split source files, design, pick or try move lists, or list due or waiting files | Listed |
| [`file-audit`](#file-audit) | Audit standing source files, manage seeds, list areas, due files or seeds and print the full report | Listed |
| [`plan`](#plan) | Print the plan an omitted target selects | Listed |
| [`models`](model-read-out.md) | Print the model read-out | Listed |
| [`replay`](#replay) | Recompute the stored series answers | Listed |
| [`disprove`](#disprove) | Record a later ruling on a finding | Listed |
| [`mark`](#mark) | Claim a reopen marker file | Hidden |
| [`episode`](#episode) | Page the watch evidence view | Hidden |
| [`ruling`, `answer`](#ruling-and-answer) | Carry a ruling and its answer to a waiting run | Hidden |

Help lists the commands a user runs. The hand-run watch calls `episode`, the ruling chat calls
`ruling` and `answer`, and the reopen step calls `mark`, so help hides them.

Long-running commands attach to the standing local viewer at startup unless `--plain` is passed;
see [Viewer attachment](output.md#viewer-attachment) for which commands attach or refuse `--plain`.

## Model settings

Edit the gitignored `tools/audit-round/settings.json` for runs from either checkout. Changes
take effect on the next run. The loader accepts JSON with line comments (`//`), block
comments (`/* */`) and trailing commas, so alternatives can stay beside the active selections
in an editor. If the file is missing, the runner creates it as plain JSON from
[default-settings.json](../default-settings.json). The read-only `file-audit print next` uses
the defaults without creating the file. An invalid file stops commands that read settings with
a validation error and remains available for correction.

The file presents `defaultAuditor` and `defaults` first, then the plan's stages in order:
`planDesign`, `planningAudit`, `coders`, `implementationAudit` and `close`. `planDesign` lists the
`designers` and `picker` that turn requirements files into an `init` plan. Each audit level lists
`auditors`, `vetters`, `ruler`, `merger`, the planning-only `fixer` and `watch`. The `split`
settings select designers and a picker and set the due-file thresholds, and `fileAudit` selects the
file-audit auditors, vetters and merger plus its nested `seedTry` block for seed-try coders,
auditors and vetters. `implementationSelfVetExclusions`, `modelReadOutExclusions`,
`maximumAutomaticRounds` and `strengthModels` come last. Field order does not affect loading.

**Defaults and overrides.** `defaults` gives an explicit model and effort for Claude, Codex and
Gemini. The tracked Gemini default is `gemini-4-neon` at `xhigh`.
Model and effort fields that accept `default` resolve independently at load time, including
list entries, `planDesign` roles, rulers, mergers, the planning fixer, watch writers and split
roles. The auditor list,
`models` read-out, fixes and ready markers therefore receive resolved selections. A ready
marker retains its coder when defaults change. The runner gets its model selections from this file.

`strengthModels` requires a base model for each assistant and accepts an optional top model.
The same names classify reported models for capability tags. Gemini's vendor letter is `g`.
Its tracked base is `gemini-4-neon`, so `gbx` selects Neon at extra high effort. A tag requesting
`t` requires a configured top model. A family alias such as `opus` follows the assistant's current
release, while a full model name pins it. The settings header shows the resolved release.
For `--auditor`, an assistant name selects its defaults. A letter tag selects
the fields it names and takes omitted fields from those defaults. The selection
applies to the audit and rebuttal together for one round. Other phases keep
their settings.

**Audit levels.** Planning targets and plan-only commit targets use `planningAudit`. Implementation
targets and ordinary commit targets with a Repo Edu group use `implementationAudit`. File targets
use `fileAudit`. A seed-try chain uses `fileAudit.seedTry.auditors` and
`fileAudit.seedTry.vetters` with `implementationAudit.ruler`, borrows `implementationAudit.merger`
when two or more parallel audit reports hold findings and borrows `implementationAudit.watch` for
its per-chain trajectory watch.

- `auditors` is a non-empty ordered list of assistant, model and effort selections. The target's
  list supplies every auditor in an automatic series, running due entries side by side. Different
  models of one vendor count separately towards the [read floor](series.md#automatic-series). A
  one-entry list runs every settings-chosen round on that entry.
- `defaultAuditor` selects the planning auditor for a chained deferral round from
  `planningAudit.auditors`. `first` chooses the first listed planning auditor; `random` picks one
  for each chained deferral round. Round data records the choice as settings-chosen.
- `vetters` lists the configured vetters in order and needs at least one entry. The runner chooses
  the panel from this list using the [vetter selection rules](sessions.md#selections). Tags must be
  distinct within a panel because they name the vet report files.
- `ruler` selects who judges C or D contests and splits. `planningAudit` and `implementationAudit`
  each require a ruler and may share that selection with the auditor or a vetter. The tracked
  rulers use Claude's default selection.
- `merger` selects the fresh read-only session that merges two or more non-empty audit reports into
  one list. `planningAudit` and `implementationAudit` each require a merger selection; tracked
  defaults use Claude's default selection.
- `watch` selects the watch writer for the level, independently of the auditor.
- `planningAudit.fixer` fixes every planning round, including one after ready or chained for a
  plan-bound deferral, and every plan-only commit audit. Planning fixes edit the plan and
  contribute no coder evidence.
- `fileAudit` is a required block. Its optional `excludedAreas` list defaults to `[]` and applies to
  [`run next` and `print next`](#file-audit). The required fields that follow are non-empty
  `auditors` and `vetters` lists, a `merger` selection and a nested `seedTry` block. Tracked
  defaults use Claude's and Gemini's default selections in `auditors` and Claude's default selection
  in `vetters` and `merger`. Duplicate vetter tags within `fileAudit.vetters` are refused. Repeated
  entries in `fileAudit.auditors` are allowed (each position keeps its own report files and round
  entry). `fileAudit` names no `ruler` (every file-audit finding enters at tier A or B) and no
  `watch`. File-round fixes use the first entry of top-level `coders`.
- `fileAudit.seedTry` is a required block directly after `fileAudit.merger` holding non-empty
  `coders`, `auditors` and `vetters` lists in execution order in the same selection shape. Tracked
  defaults use Gemini's and Claude's default selections in `coders` and Claude's default selection
  in `auditors` and `vetters`. Duplicate vetter tags within `fileAudit.seedTry.vetters` are
  refused; repeated entries in `fileAudit.seedTry.coders` are allowed (each entry runs its own
  chain in a try). A seed-try chain borrows `implementationAudit.ruler` for C or D contests,
  `implementationAudit.merger` when two or more parallel audit reports hold findings and
  `implementationAudit.watch` for its per-chain glance and watch (unlike `file-audit run`, which
  runs one round with no glance or watch); the report session runs on
  `fileAudit.seedTry.auditors[0]`.

**Coders.** `coders` is a non-empty ordered list of assistant, model and effort selections. It
sits outside the audit levels because the assigned coder implements every step and fixes the
plan's implementation audits. Ready selects the entry after the most recent ready marker's coder,
wrapping to the first. It also takes the first when there is no previous assignment or that
coder has left the list. A one-entry list always selects its sole coder.

The target determines the fixer even if an implementation fix corrects stale plan text. An
implementation target uses its ready assignment, or the first coder if unassigned. A seed-try
chain fixes on its own coder from `fileAudit.seedTry.coders`. Any other commit target with a Repo
Edu group or a file target takes the first coder of `coders` because it can change code and has no
ready assignment. The implementation audit level has no fixer field.

**Other settings.**

- `planDesign` sits directly before `planningAudit` and holds a non-empty `designers` list
  (allowing repeated selections; tracked defaults use Claude's and Gemini's default selections)
  and a required `picker` selection (tracked default uses Claude's default selection). Each
  `plan-design` session runs independently on its entry in `planDesign.designers`, and the
  `plan-pick` session runs on `planDesign.picker`.
- `close` selects an assistant, model and effort outside either audit level. Model and effort may
  take `default`. A named model must suit its assistant. A null close or the obsolete `planning`,
  `implementation` or `phases` levels are invalid. Rewrite the file or delete it to regenerate the
  defaults.
- `split.designers` is a non-empty list that allows repeated selections, each with a density
  of `normal` (the default) or `coarse`. Tracked settings use normal for Gemini and
  Claude. `split.picker` selects one fresh session, Gemini by default. `split design --models` and
  `split pick --model` replace them for one call under [split](#split).
- `split.lineFloor` is a required non-negative integer (tracked default `500`) setting the line
  floor above which a source file can be due (`lines > lineFloor`; `0` turns the floor off).
  `split.growthBound` is a required positive integer (tracked default `200`) setting how many lines
  a recorded file must grow before becoming due again (`lines >= recorded + growthBound`). Neither
  key carries an omitted-field default: a settings file missing either key fails validation.
- `implementationSelfVetExclusions` is a required list of assistant names (`claude`, `codex` or
  `gemini`; tracked default `[]`) placed directly after `fileAudit` and before
  `modelReadOutExclusions`. When an excluded assistant audits any implementation workflow
  (`implementationAudit`, `fileAudit` or `fileAudit.seedTry`), the runner removes every vetter of
  that assistant from that report's panel, whatever its model or effort; `planningAudit` is
  unchanged. If filtering leaves zero vetters for a round or file-round slot, the runner refuses
  the round before claiming it or starting any session.
- `modelReadOutExclusions` is a required list of model names (tracked default `[]`) placed
  directly after `implementationSelfVetExclusions` and before `maximumAutomaticRounds`. Listed
  models leave `pnpm audit-round models` by default alongside non-`xhigh` efforts under
  [Model read-out](model-read-out.md#the-command) until `--all-models` is passed.
- `maximumAutomaticRounds` caps an active plan or commit target's automatic series, counting
  the first round. File targets run one round and no automatic series.

Tests use independent settings from `configured-runner.ts` and `fixtures/settings.json`, so
edits to local or built-in settings cannot change their inputs. Settings tests separately cover
loading, generation and validation.

## Examples

```bash
pnpm audit-round init example
pnpm audit-round round example 2,3-5,6-7
pnpm audit-round round example plan --auditor atx
pnpm audit-round round-commits HEAD-2..HEAD plan@HEAD
pnpm audit-round disprove example example-plan-audit 2 1 --revision abx "The smaller correction was enough."
pnpm audit-round split design packages/domain/src/roster.ts --models atx,gbx
pnpm audit-round split pick packages/domain/src/roster.ts 1 2 --model atx
pnpm audit-round split try packages/domain/src/roster.ts 1
pnpm audit-round split apply packages/domain/src/roster.ts 1
pnpm audit-round file-audit run next 10
pnpm audit-round file-audit build create-result
pnpm audit-round file-audit build next 3
pnpm audit-round file-audit print pending
pnpm audit-round file-audit pass roster-owner
pnpm audit-round file-audit keep create-result gemini
pnpm audit-round file-audit fixed create-result 8838c7
pnpm audit-round file-audit print areas
pnpm audit-round file-audit print next 5 --area 'pkg-renderer-*'
pnpm audit-round file-audit print seeds 5
pnpm audit-round file-audit print
```

## round

`round` audits a plan document or its steps. `round-commits` audits Git commits.
Both commands accept `--fast` to use the first listed auditor in each automatic series and
the first eligible vetter in each round.

- [Plan targets](targets-and-files.md#plan-targets) and
  [Commit targets](targets-and-files.md#commit-targets) for what the target selects.
- [Series](series.md#series) for `--fast`, `--auditor` and the rounds that follow the
  first.
- [Watch](watch.md#watch) for `--no-watch`.
- [Stopped rounds](targets-and-files.md#stopped-rounds) for a rerun.

## The run

`run <stem> [--fast] [-v] [--plain] [--resume <step>:<session-id>]` takes a topic through close.
Invoking it grants plan creation when needed and the user's settle, ready and close calls in
advance.

An active plan takes precedence over its requirements. Without one, the run refuses an archived
stem because a close can leave requirements behind until it finishes moving evidence. For a new
stem it starts with [init](#init), including every designer even with `--fast`. Only a successful
pick with a verified `<stem>/init` commit advances to the first audit.

For an existing or newly committed plan, `lifecycleStage` in `lifecycle-stage.ts` reads the same
state a [bare plan name](targets-and-files.md#a-bare-plan-name) reads:

| Plan state | Stage |
| --- | --- |
| A `-widen` filename | The widening series |
| A settled plan whose plan-repo stem commits hold no `ready` record | The detailing series |
| A ready plan with a pending share or a missing or stale marker | The implementation |
| An implemented plan | The audit range series, which the close follows |
| An implemented plan whose full step range has settled | The close |

The full step range has settled once the newest round on it carries a runner stop and no
file-changing stem commit in either repo has landed since that round started, other than the
round's own. That stop judged every step's current code, so the listed ranges have nothing left to
read, and empty clean records change no code. Without the check, a rerun after a finished range
series audits every range again before the close.

The run resolves its starting stage and inputs before startup. It reads settings and releases
once and calls the same stage functions as the standalone commands.

- The run settles on the runner's widening `settle` answer, marks the plan ready on the runner's
  detailing `ready` answer and closes after a range series that ended without needing the user. It
  uses the same lifecycle functions and commit forms as `settle`, `ready` and `close`.
- After `settlePlan` or `readyPlan` the run reads the next stage through `lifecycleStage`, because
  a plan reopened after its ready marker keeps the marker and goes on to the implementation or the
  range series.
- Every other ending, a refused lifecycle call included, ends the run with the stage's own lines
  and recovery command.
- Each stage keeps its own files, logs and printed lines. The run adds one line per stage start
  and one ending line naming the stage it ended in, the stages it completed and that a rerun
  continues from the plan's state.
- Repeating the command runs the designers again only while there is no plan. Once the picker
  commits, even a lost final response leaves an active plan for the next run. No run file or cursor
  keeps a second copy of that state. The audit range series resumes at the range where the run
  stopped, under [Where a range list starts](targets-and-files.md#where-a-range-list-starts).

With `--fast`, each series uses its first listed auditor and first eligible vetter, including
chained planning rounds. Ready still rotates through the full coder list. Every series runs the
glance and the watch as usual. The run also accepts `-v`, `--plain` and `--resume`. A
resumed session attaches only when the run starts in the implementation; a run starting in another
stage says the session stays unused. A user who wants one explicitly selected auditor, no watch or
a read between stages runs the stage commands.

## init

`init <stem> [-v] [--plain]` turns a topic's requirements files in `plan-evidence/active/` into one
committed initial plan in the plan checkout and stops there. The [full run](#the-run) uses the
same stage and continues automatically. `plan-init.ts` owns the preflight, call log claiming,
parallel design run, joint design save, pick run and commit verification for both.

**Preflight (before starting any assistant).**

1. It refuses a path or empty stem (exit code 2), drops `.md` and `-widen` and checks `active/` in
   the plan checkout, refusing if an active plan (`<stem>.md` or `<stem>-widen.md`) already exists
   or if either target plan path has uncommitted changes (including a staged deletion). Unrelated
   staged and unstaged edits stay untouched because the picker commits only the new plan path with
   `git commit --only`.
2. It selects the paths of the topic's current `<stem>.requirements.<chat>.md` and picker-only
   `<stem>.statements.<chat>.md` files once from `plan-evidence/active/` (sorted by filename) and
   refuses if no requirements file exists.

**Designers and joint save.**

- It claims the next call number by creating `<stem>-init-<call>.log` exclusively in
  `plan-evidence/active/`, then runs every entry of `planDesign.designers` side by side in fresh
  read-only sessions from the plan checkout (`plan-design` phase), passing only the stem and the
  current requirements files (never original-statements files or earlier calls' designs).
- It waits until every designer has ended and then saves all finished designs together in designer
  order as `<stem>-init-<call>-design-<n>.<tag>.md` (emitting each saved design to the viewer as a
  `design` report document).
- If any designer fails or reports no model, the run stops before the picker, prints any saved
  design paths alongside the failure reason, session ID and original `init` or `run` command
  (preserving `--fast`, `-v` and `--plain` where given) and exits 1.
- Every call runs all designers again from scratch, including after a failed designer or a product
  question. Earlier calls' designs stay in `plan-evidence/active/` as evidence only; the picker
  receives only the designs of its own call.

**Picker and commit verification.**

- When every designer succeeds, the runner prints the saved design paths and starts one fresh
  session on `planDesign.picker` (`plan-pick` phase) from the plan checkout, passing the bare stem,
  its pre-resolved capability tag and `<model> <effort>` record, the current requirements files,
  the original-statements files (empty when none exist) and this call's saved designs in designer
  order. Both phases clear inherited round commit-hook variables (`COMMIT_AUDITOR`, `COMMIT_PHASES`
  and `COMMIT_FORM`).
- If the picker meets an unresolved product choice, it stops before writing any plan and returns
  `status: "failed"` with the question as `reason` and context in `closingNote`. The user answers
  in a contributing chat, which updates its requirements file in place, and repeats the command.
- On `status: "finished"`, the runner checks that `active/<stem>.md` or `active/<stem>-widen.md`
  exists, is committed as it stands at `HEAD` and landed an `<stem>/init` commit during the
  session, printing `Committed <sha>: <subject>`, `Plan: <path>`, the call's time line and
  `Plan init finished.`. A picker failure stops either command. If the commit landed before the
  failure, repeat `run` or continue from standalone `init` with `pnpm audit-round round <stem>`.
- The [evidence commit](targets-and-files.md#the-evidence-commit) belongs to the enclosing command.
  It includes the requirements files, original-statements files, call log and saved designs.

## settle

`settle [stem]` takes an active widening plan, or the plan `plan` prints when no stem is named. It
runs only the lifecycle Git owner: it loads no settings and starts no assistant.

`lifecycle.ts` owns the plan-file preflight and the Git operations for the user's `settle` and
`ready` calls, whether the commands or the run record them. Both keep the plan checkout's normal
hooks enabled.

1. It refuses any current filename other than a widening one, and a target plan with untracked,
   staged or unstaged changes. Unrelated work in the plan checkout remains untouched.
2. It points every link to the widening name in the plan checkout's other Markdown files outside
   `archive/` that Git does not ignore at the bare name. That is the set the repo-wide
   `rumdl fmt .` checks, and nothing else repairs a link in another file. A link whose whole text
   is the old file name takes the new name as its text too. The plan's own text stays as it is.
3. It renames the plan onto its bare name and commits the rename and the rewrites of files HEAD
   held as they stood, as `<stem>/settle: settle the plan's shape`. A rewrite in a file with
   other uncommitted changes stays uncommitted beside them, because Git commits a whole file. It
   prints those files after the commit.
4. It then claims and prints the empty settle marker file beside the commit.

## ready

`ready [stem]` takes an active settled plan through the same resolution and plan-file preflight
as `settle`. It reads settings but starts no assistant process or release lookup.

- It refuses a widening plan and a stem whose history already carries a ready marker.
- It validates the committed plan's steps and audit ranges.
- It assigns the next coder under [Model settings](#model-settings).
- It records the assigned coder in the body of
  `<stem>/ready: declare the plan ready for implementation`. The commit is empty and preserves
  unrelated staged work, through the `git commit --only --allow-empty` route it shares with
  [direct clean completion](rounds.md#clean-audits).

## implement

`implement <stem> [scope] [-v] [--plain] [--resume <step>:<session-id>]` requires an active plan
with an assigned `ready` marker, checked before assistant startup. `implement.ts` owns that gate,
the optional step scope, the per-repo landed-share scan and the sequential implementer loop.

- It parses the plan's implementation steps and scans each hosting repo's log independently. It
  reuses the per-repo progress reader of [Plan targets](targets-and-files.md#plan-targets) without
  applying bare-plan audit selection.
- It starts one fresh implementer per selected step that still has a missing share, in step order,
  on the assigned coder's resolved release and effort. `implement-output.ts` resolves the assigned
  coder's release, effort, tag and model record once.
- It verifies the landed share subjects after each implementer before continuing.
- A ruling reply resumes only that implementer, without adding a time argument.
- A failed implementer, an unanswered ruling or a missing landed share stops before the next step
  and retains its recovery session.
- After the loop, each hosting repo with every share landed receives its current `implemented`
  marker, which the runner writes through `lifecycle.ts`. The marker carries the assigned coder's
  resolved model record and capability tag.
- Each started step retains its transcript and log under
  [Step logs](targets-and-files.md#step-logs).

**Recovery.** No recovery file exists, and the runner never retries a failed implementer on its own.

- A failed implementer or missing landed share with a known session prints the entry that owned the
  implementer, with `--resume <step>:<session-id>` naming the step and its session. That entry is
  `pnpm audit-round implement <stem> [scope]` or `pnpm audit-round run <stem>`, with `-v` and
  `--plain` when they were typed. Recovery commands for `run` also keep `--fast` when supplied.
- A failure without a session prints no runner command, and the ordinary rerun remains.
- An unanswered ruling prints the implementer's assistant recovery command instead: the user answers
  in that session and reruns the runner.
- The printed command reads Git first and resumes the session with the generic continuation, on
  the same coder and release a fresh implementer would get.
- A recovery binds at most one resumed session to the step it served. It uses the session only
  while Git shows that step selected and with a pending share. Otherwise it says the session stays
  unused.
- Fresh implementers then take the remaining pending steps, and the entry continues as typed.

## close

`close [stem]` closes a plan's loop under `../plan/.agents/skills/close/references/workflow.md`.
The home `/close` and `$close` launchers both use this entry. `runClose` in `round.ts`
runs the loop-close phase alone, on the `close` settings and with its own log.

**What it takes.**

- It takes an active plan's stem, or the plan `plan` prints when none is named.
- Without `--aborted` it refuses a plan whose stem scan holds no `ready` marker, before any
  assistant starts, because the unmarked archive form records shipped work.
- `--aborted <reason>` archives an episode that never shipped and passes the reason for its
  README.
- An archived plan is refused as already closed, unless it left files behind as described below.

**The session.**

- The runner resolves the plan's open deferrals before assistant startup. It passes them in the
  phase arguments with the active plan, the capability tag and model record the session's commits
  carry and any abort reason. The close's run yields that tag and model record.
- A non-aborted close also receives the current `blocked (plan)` entries in
  `planBlockedSplits` when any exist. Before the archive move the session compares the recorded
  problem with the plan and landed code. If the redesign settled the split, the session runs
  `pnpm audit-round:close-split fine <source> <key> "<reason>"` in Repo Edu. The reason cites
  the plan and implementation commit. The helper checks the reviewed source and record under
  the split lock, then records `fine` at the committed source's current line count. A stale
  judgement skips the write. A plan that only enables a later split leaves the file waiting.
  For a previously closed plan, `pnpm audit-round:close-split list` supplies the same entries.
- One session moves the plan, rewrites the links to it and writes each repo's `closed` commit. It
  deletes nothing. It works in the plan checkout and writes only `<stem>-close.<tag>.log` beside
  the round folder's other runner files.
- Where the close would need the user's answer, including permission to archive with an open
  deferral, it fails with the question. `RoundOutput.recoveryText` prints the assistant recovery
  command of a failed close, and that command continues the session.

**After the session.**

1. A finished close that left its plan in the active folder fails, because the move is the close.
2. The runner itself moves the plan's round-data files beside the archived plan and commits them
   through `lifecycle.ts`, as a second `<stem>/closed` record with the same tag and model record.
   The session does not move them, because the runner cannot see whether a session remembered
   them. `archiveRoundData` checks that `HEAD` holds the single archived plan before moving any
   round data or letting the runner move the other round files, even when the plan has no round
   data. It then moves each existing round-data file from the round folder into its folder with a
   plain rename and commits only those paths. No archived plan, more than one, or an uncommitted
   archive move fails the close. A plan with no round data commits nothing. The printed
   `Committed` line names that commit.
3. The runner then moves the plan's other round files under
   [The close move](targets-and-files.md#the-close-move) and prints how many it moved. An aborted
   close moves the same files.

**Leftover files.** A close named for a plan already under `archive/` whose round data or round
files still sit in the round folder does only those moves and starts no session. A resumed close
session moved the plan without the runner there, so the rerun finishes the close. It stamps the
round-data commit from the close selection alone. The rerun requires the plan's move in `HEAD` and
refuses otherwise, changing nothing. A move still in the index or the working tree belongs to a
close session in flight. That session may yet stop without its commit, and the round data would
then sit in the archive beside a plan that never closed.

## split

1. `split run <source>` designs, picks and immediately carries out the selected moves. It always
   makes fresh designs, even when saved designs for the file exist.
2. `split run (next | next-retry) [n]` takes the `n` biggest files of the selector's list one by one
   (default 1) and runs `split run` on each. Every taken file counts towards `n`, whatever its
   result. It continues after `made`, `fine`, `blocked` and `skipped` and stops after
   `checks-failed`, a failed session, running out of listed files or taking `n` files. A call takes
   no file twice, because a skipped file stays due and a file that ends as `blocked` again still
   waits for a retry. Each file's title carries its number in the call and the call's total, as
   `Split of <source> (file 2 of 5)`. The title opens the split and repeats above each later phase,
   so a long call shows how far it is. The total is `n`, or the number of files the list holds when
   that is smaller, because the call ends when the list runs out. The call ends with one numbered
   entry per file that reached a result, giving its result and path and then its message. A
   blocked entry gives its cure after the word, as `4. blocked (plan)`. The
   entries use the same numbers as the titles. A line then counts the files taken by result, as
   `5 files taken: 1 made, 2 fine, 1 blocked, 1 skipped.` It names the results in the order of
   `split -h` and leaves out a result no file had, so a long call shows its outcome without a count
   by hand. A last line gives the run's time and its average per counted file, as
   `Run time 1:12 h, average 14:31 min per file.`, so a long call also shows what a file costs. Each
   time reads in hours and minutes from the hour on, in minutes and seconds from the minute on and
   in seconds below it, as `42 s`. A failed session prints the failed split's own lines first, so
   the rerun command stands above the entries. Its file has no entry, because those lines already
   say how it ended. The count names it as `1 session failed` and the average includes it. When the
   first file's session fails, the call ends with the failure lines alone, since a count of one
   would only repeat them. Run one such call at a time: two calls at once take the same files and
   repeat each other's work.
3. `split design (<source> | next | next-retry)` runs the designers side by side and saves their
   designs in designer order. The source path, hash and line count come from one snapshot. The call
   prints the design paths and the pick command, then ends as `designs-saved`.
   `--models <selections>` names the call's designers in place of `split.designers`, in the entry
   grammar of `--auditor`. Each entry runs one designer at `normal` density, in the order written,
   because a tag spells no density.
4. `split pick (<source> | next | next-retry) <number>...` compares the source's saved designs
   with those numbers in number order, including designs from different design calls. Each source
   numbers its own designs from 1, so a number names a design only together with its source. It
   loads their writer records and skips if any design's hash differs from the current source. A pick
   that chooses a design ends as `designed` with the design's path, whether the design holds moves
   or a no-split result. It prints the pick's closing line, the pick report's path, the design's
   path and the `split apply` command. `--model <selection>` names the call's picker in place of
   `split.picker` and takes one entry.
5. `split try (<source> | next | next-retry) <number>` asks the statement move tool whether it
   accepts the source's saved design with that number. It ends with `Try <number>: <word>`, where
   the word is the tool's `clean`, `refused` or `changed`, and the tool's reason follows on the next
   lines unless the word is `clean`. The call refuses a no-split design, which holds no moves. It
   starts no assistant, looks up no release, changes no code and writes no record or split result.
6. `split apply (<source> | next | next-retry) <number>` carries out the source's saved design
   with that number, whether written by a designer or repaired by the picker. The design's writer
   record gives its filename tag. The call skips if the design's hash differs from the current
   source. A no-split design returns its saved reason. The command starts no assistant and looks up
   no release.
7. `split print (next | next-retry) [n]` prints the `n` biggest files of the selector's list with
   their line counts (default 1), or reports that the list holds none. A file on the retry list also
   shows its recorded result, and a blocked file its cure, as `blocked (lift)`. The call starts no
   assistant, runs no startup checks or release lookups and writes or commits nothing in
   `plan-evidence`.

A selector is a word in place of the source that takes the biggest file of a list. `next` takes
from the due files and `next-retry` from the files that wait for a retry: those whose record says
`blocked` or `checks-failed`. Both results leave a file unsplit until something changes, and one
word takes them because the retry is the same action for both. Every form accepts both words
wherever it accepts one, so a waiting file is retried the same way a due file is taken. In
`split design`, `split pick`, `split try` and `split apply`, a design, pick or try writes no
record, so the file keeps its place and a later call with the same word takes it again. An apply
that writes a record can end that. A due file leaves its list on any record. A waiting file leaves
its list on `made` or `fine`, including a `fine` recorded by the plan's [close](#close).
When the list holds no file, the call prints that and starts no
assistant. `split run` with a selector stays its own form because it takes a count.

A waiting file is not due again until it grows, so `next` passes it by and nothing else would
bring it back. Every report on the due list therefore ends with a line that counts the waiting
files, when there are any: a `split print next`, the message that no file is due and the message
that a `split run next` used the due list up. The line names `split print next-retry`.

Each form's first word is a subcommand of `split`. Commander refuses any other first word as an
unknown command. `-v` and `--plain` follow the form name and `print` takes no option. Only
`split design` takes `--models` and only `split pick` takes `--model`. `split -h` lists
every form with the source path, saved files, result words and due rules. A form's own `-h` prints
only its forms, says what a source is when the form takes one and points to `split -h` for the
rest. The `split pick` help also names the design filename its numbers come from. The form lines
write the selector words out, as in `(<source> | next | next-retry)`, so the line that gives the
syntax shows that they are allowed. Text below the forms alone hid the words from a reader of the
syntax. `split print` takes the selector as an operand for the same reason: one grammar names the
lists in all six forms.

`split-due.ts` builds both lists, counting lines with the split snapshot's shared function and
sorting biggest first (tie-broken by path). The due list comes from the architecture check's
source inventory (`apps/`, `packages/` and `tools/` `.ts` and `.tsx` files under `src/`). A file
is due when `lines > split.lineFloor` and either it has no record in
`plan-evidence/splits/records.json` or `lines >= recorded + split.growthBound` (shrinking never
makes a file due). The retry list comes from the records alone: a file waits for a retry while its
record says `blocked` or `checks-failed`, whatever its size, and a recorded file that no longer
exists is left out. The record's result plays no part in the due rule, so a waiting file that grew
by the bound is on both lists. Whichever call takes it writes the record that settles both.

The source path is relative to Repo Edu and belongs to a workspace package. Unanimous no-split
results stand without a picker session. Blocked designs are unanimous only when they name the same
cure, because the user acts on that word. The runner writes the pick report and any new design from
the pick result. It takes their numbers and writes them in one step under the split lock, so two
picks of one source at the same time never share a number or drop a writer's record. A design call
saves the same way: it takes its numbers after every designer has ended, so a pick that saves a
design of the same source meanwhile keeps its own number.

The statement move tool tries a design in the call that carries it out: once in `split apply` and
once in `split run`, for the chosen design. `split design` and `split pick` try nothing. A trial
of a design that is not carried out yields only whether the tool accepts it, and it costs minutes
under the split lock. The runner therefore spends that trial only when the user asks for it with
`split try`. A picker can choose a list the tool refuses. The call that carries that design out
then ends as `blocked` with the cure `tool` and writes no file. The refusal is the tool's own
statement, so the runner names that cure itself. A pick still skips when the source's hash changed
while its picker ran.

The trial runs under the split lock. A clean result supplies every path and text to write.
A split that carries out moves holds the same lock while checking Repo Edu for local edits
(including ignored files at the paths the runner would change) and writing the returned texts.

A package may keep an ownership table at `references/ownership.md` with a row for each file
directly under its `src/`, as [this tool does](ownership.md). A split of such a file also writes
that table. `ownership-table.ts` adds each file the split creates beside the source to the source's
row, directly after the source's name. The row's files then still own together what the row says,
and the sections it names still describe them. The row therefore stays true with no session to
reword it, and a later session may give a new file its own row. The table is one more file of the
split: local edits to it skip the call, a failed check restores it and the split commit holds it.
A table with no row for the source stays as it is.

The lock lives in the Repo Edu Git folder. The statement move tool runs in a child process so the
lock can refresh. Stopping the runner cancels the trial in that process. `pnpm check` and the
package tests run outside the lock, one command after the other. A failed check restores the files
under the lock. A successful split commit credits the saved design's writer and names the design
by number and filename.

Every call of `split run` or `split apply` that ends as `made`, `fine`, `blocked` or
`checks-failed` writes the file's split record in `plan-evidence/splits/records.json` under the
split lock and replaces the file by rename, keeping entries sorted by source path. `split design`,
`split pick` and `split try` write no record, whatever their result. A pick and a try only advise,
so the record comes from the call that acts on a design. Otherwise their result would stand for a
design the user never chose to carry out. `skipped` and failed sessions write no record either. For
`fine`, `blocked` and `checks-failed`, the record keeps the source snapshot's line count. A
`blocked` record also keeps the cure. A
failed check's output goes to the call's log alone, because a package's test output can run to
thousands of lines. The `checks-failed` message names the failed command and that log, as
`pnpm check failed. Output: <log path>`. For `made`, after checks pass and the split commit lands,
the runner reads the committed source and each move target from disk with the shared line-count
function and writes one record for each, leaving files changed only to repoint imports unrecorded.
A later result replaces that path's record and leaves other sources unchanged.

A run, design, pick or apply that finishes ends with its split result: the line
`Split result: <word>` and the message below it. The words are those of `split -h`. A blocked
result carries its cure after the word, as `Split result: blocked (plan)`. The cure is `lift`,
`plan` or `tool`, and the design workflow's
[Name the cure](../../../.agents/skills/design/references/workflow.md#name-the-cure) owns what each
means. One word could not tell a file a chat can lift from one that waits for a plan or a tool
fix, and the user's next step differs for each. The result is
prose under
[What reaches the terminal](output.md#what-reaches-the-terminal-the-log-and-the-transcript), and no
code reads it back. A try ends with its own lines instead, because the tool's word is no result for
the file. The line above either ending gives the call's time, and
[Runner steps](output.md#runner-steps) lists the lines a call prints for its own work. A failed
session prints its reason, session ID and rerun command. A failed design reruns every designer, and
a failed `split design` with a selector names the file it took and keeps its `--models`. A failed
picker inside `split run` reruns as `split pick` with the saved design numbers. A failed
`split pick` reruns as typed, keeping its `--model`, and a failed `split pick` with a selector names
the file it took and keeps its numbers and `--model`.

## file-audit

1. `file-audit run <source>` runs one file-audit round on the named Repo Edu source file, also when
   it already has a record in `plan-evidence/file-audits/records.json`. When `fileAudit.auditors`
   lists two or more entries, every listed auditor runs its audit, vet panel and optional rebuttal
   side by side; when two or more reports hold findings, `fileAudit.merger` merges them into one
   numbered list, every derived question (contests, splits, referrals, mixed plan answers and
   keep-vs-drop disagreements) waits once after the merge and one fix runs on the merged list. A
   finished file audit replaces the file's record and seeds. A stopped file audit continues only
   when every auditor finished its audit and kept its audit report on disk (keeping its saved
   lanes, finished reports and any reusable merge report), and opens a new round on that file
   otherwise. On a stopped parallel round that already landed a fix commit, the runner instead
   refuses the rerun if a required report (audit, merge, vet or rebuttal) is missing or the vet
   panel no longer matches the saved reviews. Before the audit starts,
   `lookupKnownSeeds` collects stored seeds from other files' records whose `files` field names the
   source (excluding the file's own previous record so a named re-read starts fresh) and hands them
   to audit, vet and merge. The file audit ends after its single round with no further read and no
   automatic commit audit. When the fix lands one or more commits in Repo Edu, the runner prints a
   [direct-fix notice](output.md#direct-fix-notice) naming each commit, each applied finding's tier
   and title, that code changed with no plan and no audit has read it, and the `round-commits`
   command that audits it. When the record holds seeds, the runner prints a
   [seed notice](output.md#seed-notice) naming each one with the command that tries it. The
   source path is relative to Repo Edu, belongs to a workspace package
   under `apps/`, `packages/` or `tools/` and must be committed at `HEAD` (`resolveFileTarget`).
2. `file-audit run next [n] [--area <area>]` takes up to `n` unrecorded due source files one after
   another (default 1) and runs one file audit on each. It stops on a failed round, an unanswered
   ruling, running out of due files or taking `n` files. Each round title carries its position in
   the call, as `File audit of <source> (file 2 of 5, round 1)`. When at least one file finished,
   the call ends with one numbered entry per completed file (repeating under its file each landed
   direct-fix commit with its `round-commits` command and the names of its seeds), a count of its
   results (`files read`,
   `sound`, `with findings`, `findings fixed`, `seeds` and any stopped file) and a line with the
   run time and average per counted file. After a fix commit lands in Repo Edu, the call rebuilds
   the due list before taking the next file; after a zero-commit sound or seed-only round it
   filters the already-ranked list against the updated records. Run one `file-audit run next` call
   at a time: two calls at once take the same files and repeat each other's work.
3. `file-audit build <seed>` starts or continues a try of a seed from
   `plan-evidence/file-audits/records.json`. Only `build` and `keep` need the sibling checkout
   `repo-edu-tries`. They stop before making changes if it is missing. The runner never creates
   it or pushes. For a fresh try it fetches Repo Edu's `HEAD` by ID into `repo-edu-tries`.
   Each entry in `fileAudit.seedTry.coders` gets an installed worktree `repo-edu-try-<seed>-<i>`
   beside Repo Edu on a new branch `<seed>/try-<n>/build-<i>` at that commit. If setup fails
   before the first successful write of `try.json`, the runner removes only the worktrees and
   branches it just made so a retry can use the same names. A continuing try keeps its branches
   and worktrees. After the write, the coders build side by side under
   `.agents/skills/implement/references/seed-build.md`. The runner checks that each copy
   lands one build commit with its own `<seed>/try-<n>-build-<i>` opening. The hook writes this
   opening for the build and adds `-audit` for its fixes and clean records. Each build runs its
   own automatic commit series in that copy using
   `fileAudit.seedTry.auditors`, `fileAudit.seedTry.vetters`, `implementationAudit.ruler`,
   `implementationAudit.merger` (when two or more parallel audit reports hold findings),
   `implementationAudit.watch` (for each chain's independent glance and watch after a settled fix,
   saving `-9-watch.<tag>.md` in the try folder and storing the admitted watch result on the
   fix-owning round-data entry without touching plan `watch.json`) and that chain's coder as fixer.
   When every chain finishes, the runner starts one fresh read-only report session on
   `fileAudit.seedTry.auditors[0]` under `tools/audit-round/references/seed-try-report.md`, writes
   `report.md` beside `try.json` in `plan-evidence/file-audits/tries/<seed>/try-<n>/`, prints the
   Markdown report and lands nothing in the main checkout. If a chain round finishes with an
   admitted red watch grade and no series answer, only that chain pauses with unfinished `red-watch`
   status (before the round limit), keeping its handoff in `active/` and its copy and printing the
   seed, coder number, watch path and named build command in the stop notice while sibling chains
   finish. The stopped-try summary names that chain's `keep` command. A red-only pause
   stops the try with exit code `0` (while a failure still exits `1`) and withholds the report and
   `print pending` entry. Rerunning continues only unfinished builds, chains (opening a red-paused
   chain normally with its retained fixes without repeating the finished round or stopping again on
   the old grade) or the report session in the same folder. After the report and finished record
   are saved, the runner [archives the try](#archiving-a-seed-try). A later named build removes
   the old copies and starts a fresh try from current `HEAD` in the next
   [numbered folder](targets-and-files.md#names). Earlier reports stay in place.
4. `file-audit keep <seed> <coder>` fetches the chosen build and every recorded fix from
   `repo-edu-tries` in one Git call. It names each commit by full ID. A later fix can start
   from the build again and leave an earlier fix out of its history. The IDs work even in a
   clone with only `main`. The fetch adds no branch or tag to Repo Edu.
   For a stopped try, the runner adds any fixes that the chain's rounds saved before
   `try.json` could record them. It keeps each fix once in round order and skips clean audits.
   If reading or fetching the commits fails, nothing lands. The runner applies the same list
   to Repo Edu's `HEAD` in order via `git cherry-pick`, keeping the exact messages.
   `<coder>` selects one chain
   of the current try by assistant name, capability tag (full or partial), configured model,
   resolved release, full coder label or 1-based build number (use the build number when
   `fileAudit.seedTry.coders` lists a coder twice). The chain needs a landed build and the try must
   not be running (`try.json` status `in-progress`), because keeping removes the copies its sessions
   work in. The chain's series may have stopped before finishing (`interrupted`, `failed`,
   `awaiting-ruling` or `red-watch`): the commits it has land as they stand, its last fix has had no
   audit and no report session runs. A finished series gives no stronger proof, since a chain that
   ends at the round limit also leaves its last fix unread. A red watch asks the user to stop adding
   rounds, so `keep` must not require more of them. If Git refuses a commit, the runner prints
   Git's message and leaves the copies and `try.json` untouched. It undoes any earlier picks
   while keeping staged and unstaged changes. If `git cherry-pick --abort` fails, it warns that
   the Repo Edu checkout may have changed and prints the abort error too.
   When the commits land, the runner saves the full list of original fix IDs and the new
   IDs of the kept commits together in `try.json`. This ends a stopped
   try and triggers [archiving and removal](#archiving-a-seed-try). Keeping starts no
   assistant, runs no checks and reads no settings.
5. `file-audit fixed <seed> <commit>...` marks the stored seed named `<seed>` as fixed by one or
   more Repo Edu commits. It serves a seed fixed outside a seed try, by a hand commit, a plan or a
   commit audit, which no try record can show. `findStoredSeed` in `file-audit-records.ts` refuses
   a name no record holds and a name stored under several sources, as `file-audit build` does.
   Each `<commit>` must name a commit in the Repo Edu checkout; one that names none is refused
   with exit code 2 before the record changes. The runner stores the full commit IDs in typed
   order, each once, as the seed's `fixedBy` list in `plan-evidence/file-audits/records.json` and
   prints each commit's short ID and subject. Running the form again on the same seed replaces
   the list, which corrects a wrong mark, and prints the list it replaced. The seed stays in its
   file's record and in the area counts. `lookupKnownSeeds` still hands it to audits of the other
   files it names, `file-audit build <seed>` still tries it and a named re-read of its file still
   replaces the record with the mark. Starts no assistant, runs no checks and reads no settings.
6. `file-audit print next [n] [--area <area>]` prints up to `n` due source files (default 1) in
   the exact order `file-audit run next` would take them, with each file's primary area, role
   (`coordinator` or `other`), line count and a `continuing` marker when its file audit stopped
   early. Starts no assistant, performs no startup checks or release lookups and writes or commits
   nothing.
7. `file-audit print areas` lists all primary and cover IDs alphabetically, one per line. It reads
   the area model without consulting settings, the source inventory or audit history.
8. `file-audit print seeds [n] [--all]` prints only the seed entries from the full report and
   reports how many matches it shows. It lists open seeds by default, including seeds tried without
   keeping a chain. `--all` includes fixed seeds. An optional positive `n` limits the list after
   filtering. The runner reads round data only for sources in the displayed list and skips the area
   model and source inventory. It starts no assistant and writes nothing.
9. `file-audit print` lists every stored seed once (sorted by tier, rarity and name, showing its
   tier, rarity, harm when non-ordinary, state — `not tried`, `tried with no chain kept` (unfinished
   or awaiting a keep decision), `passed`, `fixed by a kept build` or `fixed by commit <short id>`
   for a seed that `file-audit fixed` marked, which wins over any try state and reads
   `fixed by commits` with several — name, finding title when recorded in the source's round data,
   scope, every file in `files`, its round-files folder path and its contributing report filenames
   and finding numbers), followed by a per-primary-area table (`Read`, `Sound`, `Fixed` and
   `Seeds`), a closing total naming open seeds beside fixed seeds (those fixed by a kept build or
   marked by `file-audit fixed`), a per-auditor table over all recorded files under `## Per auditor`
   (one row per auditor sorted by label with audits, compared audits in the `Compared` column for
   multi-auditor rounds, findings reported, kept fixes, kept seeds and dropped findings per tier,
   kept faults found alone, shared and missed, plan-answer disagreements split by auditor answer and
   user outcome taken and total/average audit minutes; comparison columns cover only compared audits
   and show `—` when an auditor ran only in single-auditor rounds; recommends nothing), a
   two-auditor capture-recapture missed-faults estimate printed beneath the table for every distinct
   auditor pair that ran two-auditor rounds and found at least one kept fault together
   (`(keptFirst * keptSecond) / shared` estimated total minus faults found, noting that independent
   misses are assumed so it is a floor if both models share misses), each seed's current try report
   under `## Tries` and one table comparing coders across current tries under `## Per coder` (builds
   started and finished, chains kept, rounds per chain, kept findings per tier, parts fixed of parts
   found after the build and at the end, product choices, test cases by kind and average minutes per
   build and per chain, with no rank or recommendation). A named re-read replaces its file's record,
   so each file counts once. A seed counts once for each distinct primary area named in its `files`
   field (including areas with zero read files) and once in the closing total. The area table has no
   rows for cover areas. File audits stay out of `pnpm audit-round models`. Starts no assistant,
   runs no dependency-cruiser graph pass and writes or commits nothing.
10. `file-audit build next [n]` tries up to `n` open seeds sequentially (default 1).
    The seed input shared by audit and fix reserves the exact name `next` for this command.
    `nextSeedBuilds` in `file-audit-due.ts` takes unfinished tries before untried seeds, each
    group in `print seeds` order. It reads the list again after each try to skip seeds fixed
    or completed during the call. A try belonging to a different source under the same name
    also stays untouched. Only a named build can start another try after one finishes.
    A failure, an interruption, an unanswered ruling or a red watch stops the batch. Coders
    within each try still run side by side. Run one batch at a time to avoid taking the same seeds.
11. `file-audit print pending` lists only seeds whose current try is complete and awaits a decision,
    oldest start first, with report paths, a numbered `keep` command per coder and the `pass`
    command. A kept chain, a pass or a matching `fixedBy` mark removes the reminder. The list reads
    the saved tries even when a later file audit no longer lists their seeds. Every `build` and
    `keep` ends with the same list, including on an early stop. Reading it starts no session and
    writes nothing.
12. `file-audit pass <seed>` records `passed` in the current try's `status` if it awaits a decision.
    The seed stays open. The report and worktrees remain available for a later explicit `keep`,
    which replaces the pass decision. A named rebuild starts fresh. Passing starts no session and
    reads no settings.

Each form's first word is a subcommand of `file-audit`. Commander refuses any other first word as an
unknown command. Only `run` and `build` take `-v` and `--plain`. Only `run next` and `print next`
take `--area <area>`. Only `print seeds` takes `--all`. `file-audit` alone or `file-audit -h`
prints all forms with the steps after a file audit, the due rules, records and caveats.
Each subcommand's `-h` prints only its own forms and points to `file-audit -h`.

`run next` and `print next` accept one `--area` value. It and each entry of
`fileAudit.excludedAreas` match an exact primary or cover ID or a prefix ending in `*`. Quote the
prefix in the shell. For example, `--area 'pkg-renderer-*'` selects all renderer areas. In settings,
`["tool-*"]` skips all tools. A value matching no ID gives exit code 2 and lists the valid IDs.

The runner skips any file whose primary area or any cover matches an exclusion before ranking
files, even with `--area` or a stopped audit. Exclusions leave named audits and reports unchanged.

`file-audit-due.ts` builds the due list from the architecture check's source inventory
(`readSourceInventory`), area reader (`loadAreaModel`, `compileAreaModel` and
`reconcileAreaModel`) and import graph (`runDependencyCruiserAnalysis`, counting every import
including type-only imports), with line counts from `split-source.ts`:

- Test files (`!isProductionSource`, matching `__tests__/` or `.test.ts`/`.test.tsx`) and
  re-export-only files (parsed with TypeScript's AST: files whose statements only pass on exports
  plus static `packageId` and `workspaceDependencies` barrel metadata) are excluded from the due
  list. In the import graph, re-export-only files pass their re-exported imports through
  transitively so a file importing a barrel counts the area files behind it.
- Inside an area, a coordinator is an eligible file that imports more eligible files of that area
  than eligible files of that area import it (including a file imported by none that imports at
  least one). Eligible files sort coordinators first and other files second, each group biggest
  first and tie-broken by path, fixing each file's 1-based place across all eligible files of the
  area, read or not.
- **Width order** applies by default and when `--area` matches several IDs. It sorts unrecorded
  files by fixed place within their primary area first and line count second. Primary areas take
  turns and each file appears once even when several covers match.
- **Depth order** applies when `--area` matches one ID. It takes unrecorded eligible files in
  that area's coordinator-first, biggest-first order. For a cover, it counts imports between
  eligible files across primary areas.
- **Continuing a stopped file audit**: any unrecorded in-scope file whose
  `<file-label>-rounds.json` ends in a stopped round (`hasStoppedFileAudit(rounds)`, using
  `stoppedEarly`) is placed first ahead of unstarted due files, so `next` takes it before starting
  a new file. Rerunning continues the stopped round when every auditor finished its audit and kept
  its audit report on disk, and opens a fresh round on that file otherwise. On a stopped parallel
  round that already landed a fix commit, the runner instead refuses the rerun if a required report
  (audit, merge, vet or rebuttal) is missing or the vet panel no longer matches the saved reviews.

`file-audit-output.ts` owns the `file-audit run` stage, calling `runFileAudit` in `file-audit.ts`,
printing the direct-fix notice, the seed notice and the closing summary and reusing `command.ts`'s
`RoundOutput`, ruling wait and evidence commit. Every stopped file round prints
`Rerun: pnpm audit-round file-audit run <source>` (keeping `-v` and `--plain` when typed). It also
owns the `file-audit fixed` stage, which resolves the commits in Repo Edu and calls
`markStoredSeedFixed` in `file-audit-records.ts`.
`seed-try-output.ts` owns the `file-audit build` and `file-audit keep` stages, calling `runSeedTry`
(`seed-try.ts`), `runSeedTryChain` (`seed-try-chain.ts`) and `keepSeedTry` (`seed-try-keep.ts`).
Once the runner selects a saved open try or saves a fresh one, the closing notice gives
`Rerun: pnpm audit-round file-audit build <seed>` if the try stays open. It keeps `-v` and
`--plain` when typed. This includes a failed checkout or startup before a build resumes.

### Archiving a seed try

`seed-try-archive.ts` serves both `build` and `keep`. A push of `main` carries all archived
tries. The runner never pushes. A try that can still continue stays on its local branches.

1. Look along the first parents of `main` for a subject starting with the exact
   `<seed>/try-<n>:` of the ended try. Reuse an existing entry. Before setting up a fresh try,
   refuse a name already there. An older `plan-evidence` checkout could otherwise give new
   builds an archived try's name.
2. Read every local build branch. A branch can move between rounds. Require it to include
   the original build and all fixes recorded in `try.json`. Check every Repo Edu commit in
   the chain's round data too, including clean audits. For an unfinished chain with a working
   folder, also require the branch to include that folder's `HEAD`. A build or audit can stop
   after committing off the branch but before the runner saves the ID.
   Use `git commit-tree` with the previous tree and tip of
   `main` as tree and first parent. Further parents are the branch tips in build order, even
   for unfinished builds and trailing clean records. The message names the shared start and
   each build's number, coder and full ID. A branch still at the start has no commit and adds
   no parent. Use `git update-ref` with the previous tip so a concurrent write wins.
3. If the lookup, branch check or write fails, stop even in a batch. Keep the worktrees and
   branches. Repeat the command that called the archive. If an early `keep` cannot open the
   checkout, it reports that the try stays local. No archive write was attempted.
   If the checkout or `main` is unavailable for an ended try, both commands name the saved
   work and report that the archive status is unknown. A named `build` completes a saved
   report's missing entry and returns.
   A `keep` on a finished or passed try completes that entry before applying the chain.
   Substituting `build` for `keep` could start a fresh try if the entry already exists.
4. Leave the copies available after a report or a pass. At a keep or before a fresh try,
   move any handoffs due after a keep from `active/` to the try folder. Remove all the
   worktrees before deleting local branches. Each deletion requires the ID recorded for this
   build in the archive entry. An absent branch needs no work. A moved or busy branch or a
   failed removal stops clean-up before reuse.
5. Once kept IDs are saved, repeating the same `keep` finishes outstanding work only.
   A completed keep refuses a second pick. A named `build` also finishes the previous keep's
   archive and clean-up before starting again.
6. If the IDs could not be read, counted or saved after a successful pick, the runner
   [explains how to undo the pick](output.md#run-description). The record still allows a new
   pick or a stopped try to continue. Neither is safe until the user has undone that pick.

## plan

`plan` prints the plan an omitted target selects, as its absolute path, and writes nothing, so a
user can see it before a round or a close takes it. The home `/brief-plan` runs `plan` for an
omitted stem.

## replay

`replay` reads every active and archived plan's retained round data and every commit series' data
file. A commit series lives in the round folder or its own folder under `commits/`, so its answers
count once. Loose recovered files directly in `commits/` and seed-try chains under
`file-audits/tries/` stay out. Replay starts no assistant and writes nothing.

- It applies the automatic-series decision function of `judge.ts` to each grouped round holding a
  stored series answer (`round.answer`), keeping every sibling lane in `historicalEvidence`. It
  computes the decision time from `round.answer.entry`'s phases before `judge`, counting parallel
  `vet` phases once at their longest duration so parallel lanes and parallel vetters do not push
  the answer time past subsequent markers. `replay.ts` reads each answer stored without an auditor
  list as the assistant-keyed rules that produced it.
- It prints the computed answer, the stored answer, the next round's findings (counting
  `next.effectiveFindings` so merged faults count once, or printing `unmerged` when
  `effectiveFindings` is `null` such as after a failed merge) and whether the row is in the fixed
  corpus. A stored one-auditor answer from a sequential series matches a computed auditor set when
  the set holds that entry; a stored auditor list matches when both lists hold the same auditors in
  list order; stop, settle and ready answers match directly.
- Its ordinary totals cover every stored answer and count commit series as their own phase.
- Its fixed Baseline totals use plan entries started before
  `2026-11-08T18:53:13Z`, with the historical auditor list fixed by the deterministic-judge plan.

## disprove

`disprove` records the user's later ruling on a finding in one active or archived plan's round
data. It writes through the shared atomic writer, starts no assistant and reads no settings.

- `disprove <stem> <target> <round> <finding> <reason>` finds the exact stored target and round
  number in the plan's planning or implementation round data through `readStoredRound` and
  `resolveStoredRoundFinding`. Older target names still identify their rounds. On a round with a
  finished merge, `<finding>` names the merged finding number (matching the fix's commit record
  bullets and the `models` ruling tables), and without `--revision` or `--vetters` the ruling
  applies to every joined finding in that merged group. Rounds whose merge failed are refused
  because no settled merged numbering exists. The command records the date and the user's full
  reason on the named finding. A rerun replaces that entry. Without an option the ruling says the
  finding was wrong.
- Adding `--vet` records that the finding stood as written, even if every vetter accepted it.
- Adding `--revision <tag>` credits the named vetter's revision. The command checks that the
  vetter revised this finding (or at least one joined finding on a merged round). On a merged round,
  the ruling applies only to joined findings holding that vetter's revision and joined findings
  without one keep their stored result.
- Adding `--vetters <tags>` credits the named vetters' verdicts, with the meaning of a round
  winner that lists those tags. Commas or spaces separate the tags. The command checks that each
  vetter gave a verdict on this finding (or at least one joined finding on a merged round). On a
  merged round, the ruling applies only to joined findings holding a verdict from a named vetter and
  joined findings without one keep their stored result. The ruling names who was right, so the
  finding keeps the outcome and final tier its round recorded. Two verdicts can both be right, for
  example when two doctrine texts give different grades, and no other form can say so.
- Only one of `--vetters`, `--revision`, `--vet` and `--by` may be used.
- `disprove <stem> <target> --by "<model> <effort>" <reason>` records a finding that retained
  round data does not hold, under the manually named auditor. It creates the round-kind file when
  it does not exist. Each such ruling appends, because two unrecorded findings by one auditor may
  both be real.
- Adding `--implementation <A|B|C|D>` to `--by` records an implementation finding against the
  named coder. It requires an implementation target and cannot accompany `--vet`, `--revision` or
  `--vetters`.
  It appends to the same later-ruling list without inventing an audit round. The model read-out
  displays it under **Implementation findings** and counts it against that coder once the plan
  qualifies for the coder comparison. Like other rulings without a known round, it is omitted
  from a date-filtered read-out.

An active plan's file in the round folder stays there until loop-close moves it. An archived
plan's file is committed alone, as the tag-free `<stem>/disprove:` form with the reason as its
body. The `--vet` ruling uses `vet finding` in that subject. Every other attached ruling uses
`finding`. A detached ruling or implementation finding uses `by <model> <effort>`.

## mark

`mark reopen [stem]` claims the next plan-round number of an active plan, or of the plan `plan`
prints when none is named. It writes the empty `<stem>-plan-audit-<round>-0-reopen.md` in the round
folder and prints its path. The marker file takes a number so a file list shows where the reopen
fell among the rounds. The **Round completion** section of
`../plan/.agents/references/planning-rules.md` specifies when to write the marker. The command loads
no settings, resolves no release and starts no assistant.

## episode

`episode [stem-or-commit] --lines <start>-<end>` prints one one-based inclusive line range from
the current view of the [episode evidence](watch.md#episode-evidence).

- It resolves the target before reading the range. Omission selects the newest topic: the newest
  stem commit across both histories by commit date. A commit is an explicit anchor in whichever
  repo holds its SHA, and the peer keeps its own anchor. HEAD forms mean Repo Edu.
- The first line states the returned range and the view's current total line count, on every
  call. An out-of-range request reports `none` and returns no evidence lines.
- Each call reads both histories and the current round data again.
- It resolves no release, starts no assistant and writes no file, cache entry or snapshot.

## ruling and answer

`ruling [target]` and `answer [target] <file>` are the ruling chat's two carriers to a run that
waits for a ruling, under [Ruling wait](rounds.md#ruling-wait). Both start no assistant,
read no settings and write no file.

- `ruling` prints what the waiting run asks and the answer form.
- `answer` carries one JSON answer document to the waiting run, prints the waiting run's response
  and exits 1 on a refusal.
- With no target they take the one run that waits and refuse when none or several wait.
- The chat follows [Answering a ruling](../../../.agents/skills/fix/references/answer.md).
  The notice lists the command for Claude, Codex and Antigravity. The same target identifies
  the wait in each app. See [Ruling wait](rounds.md#ruling-wait).
- [Invocation](../CLAUDE.md#invocation) describes each app's permissions for reaching the runner.

## Contract recorder

`pnpm audit-round:contract [claude|codex|gemini|all]` records all three assistants by default.
To refresh Gemini alone, run `pnpm audit-round:contract gemini` from the Repo Edu root in
your shell. The recorder uses the same assistant invocation and output code as a round, with a probe
prompt on the built-in default selection. Run it when an assistant release changes the event
stream the runner reads.

- It requires successful and deliberately failed shell calls before replacing any selected
  fixtures.
- The Claude probe also ends a turn on a background command and the recorder requires that second
  turn, so the recording pins one result per turn.
- A second probe resumes the first session and requires token usage from both invocations.
- Both probes use the fix schema and require a valid structured result. The Claude recording also
  keeps a finished turn without the object before its final turn.
- For Gemini the recorder keeps the session ID and model, tool and response events and the
  final result with usage. It saves the fresh and resumed streams, the assistant version and the
  shared recording date.
- It invokes no workflow and refreshes only this package's recordings.
