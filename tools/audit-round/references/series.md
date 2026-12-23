# Series

This file describes the rounds that follow one another on a target: the automatic series and its
fixed rules, scope lists, open deferrals and single-round `--auditor` runs. Read
[`glossaries/audit-round.md`](../../../glossaries/audit-round.md) and the runner's
[CLAUDE.md](../CLAUDE.md) first. See [Ownership](ownership.md) for the source files.

## Series

`command.ts` owns the round sequence on one target and its counter. Without `--auditor`, an active
plan or commit target runs an [automatic series](#automatic-series). With `--auditor`, it runs one
round on the chosen auditor and applies no automatic decision.

- Each round records its own file pair. The command runner opens one output per round, retires the
  previous one first, and reads updates and settings once for the whole run before opening any
  files.
- Every round's title carries the number it claimed or continued for its target, so a rerun's
  first round names the round its data records.
- Required write failures stop phase progression. If recording itself fails, the emergency channel
  still reports the known session and the same `Rerun:` line as the round's ending.
- Failure or leaving a ruling without a reply stops a series or an `--auditor` round. A submitted
  reply resumes the fix, then continues an automatic series after the round completes.
- The series returns its ending as a value, so a reader never parses the printed lines: `settle` or
  `ready` for the runner's lifecycle answer, `complete` for a runner stop or a finished `--auditor`
  round, `limit` for the maximum and `stopped` for an ending that needs the user (including a
  stop-after-round request that cut further work short). A complete commit series moves under
  [The series move](targets-and-files.md#the-series-move); a stop-after-round request with work
  still due leaves a commit series in the round folder.

### Auditor options

`command-grammar.ts` reads `--auditor` in `withAuditorOptions` through `optionEntry`, backed by
`parseEntries` in `entries.ts`. It refuses an empty value or more than one entry.
[Selections](sessions.md#selections) says how an entry resolves.

- `--auditor` names one auditor (`claude`, `codex`, `gemini` or a capability tag) and runs one
  single-lane round on the named plan scope or commit target, with no automatic series decision.
  When the target's newest round stopped early with kept audit reports, the call finishes that
  round as its one round; running the command again runs the chosen auditor.
- `--fast` uses only the first listed auditor in an automatic series, so a fast series runs one
  lane. Both automatic series and `--auditor` calls use the first eligible vetter in each round.
  The printed rerun command keeps `--fast`. See
  [What the continued round keeps](targets-and-files.md#what-the-continued-round-keeps) for the
  auditor and panel a continued round uses.

`entries.ts` owns the shared entry splitter (`splitEntries`), command-option entry parser
(`parseEntries`) and startup-resolved auditor lookup (`auditorSetting`). Commit references, plan
scopes, `disprove --vetters`, `--auditor` and a split call's `--models` and `--model` share this
grammar, where entries are separated by commas, spaces or line breaks. Each parsed selection keeps
the user's spelling in `text` for rerun commands, and `auditorSetting` resolves an auditor through
the same phase settings and startup releases as the round.

### Automatic series

The series reads the target's auditor list (`planningAudit.auditors`,
`implementationAudit.auditors` or `fileAudit.seedTry.auditors`). Whenever two
or more listed auditors are due for a round, the series runs them side by side through
[Multi-auditor rounds](rounds.md#multi-auditor-rounds); when only one listed auditor is due (or
`--fast` selects one entry), it runs a single-lane round.

**Opening.** `openingAuditors` applies rule 3 to the target's retained data:

- The series opens with every listed auditor without a current read, side by side in list order, so
  a rerun after a failed round continues where the series stood.
- When every listed auditor already has a current read, every listed auditor opens side by side in
  list order, because the rules give that round no missing reader and the user asked for one.

**Decision.** After each round that is not red and did not change the plan's phase, the runner
applies the three fixed rules in `judge.ts`, which the plan repo's `STOP-CONDITIONS.md` states. A
round that changes the plan's phase finishes without a series answer. `judge.ts` builds bounded
evidence for the decision:

- A plan target supplies all of the stem's planning and implementation round data plus its episode
  commits, while reads and real-bug events count only on the current target. A commit target
  supplies only its round data.
- A read is settled when its findings have outcomes and it has a landed record, except that a
  finished or current commit round needs none, because a commit round whose every accepted finding
  needs a listed-file change lands nothing. The current `in-progress` entry is eligible.
- Shared scope-changing events (init, settle, reopen, plan step and off-round plan edit) make every
  listed auditor's earlier read stale. A retained audit with a real bug makes only its own auditor's
  read on that target stale, and a kept merged entry of real-bug tier counts as a real bug for every
  auditor with a finding joined in it (leaving other listed auditors' reads current); hand-run
  audits and corrections below the phase's real-bug tier leave all reads current.
- A retained real-bug round takes its event time from its latest landed record commit, so an
  overlapping audit by that auditor that started before the fix is not current.
- A read belongs to the listed auditor whose selection its audit launched on, as the round data
  records it, because an assistant may report another model or effort than it was asked for.

The answer follows from that evidence:

- When every listed auditor has a current read, widening follows the current round's retained
  settling recommendation (a clean widening round with several lanes answers settle only when every
  line says settle, and any `keep open` line answers stop and is printed), detailing answers ready
  before the ready marker and every other series answers stop.
- Otherwise, rule 3 sends every listed auditor without a current read in the next round, side by
  side in list order. After a round with a real bug, only the auditors whose findings (or kept
  merged entries) were real bugs lack a current read, so they alone read again, solo or side by
  side.
- The reason names each due auditor's last read of the target and the latest event, or says that
  the auditor has no read. The bare conclusion left the reader to work out which event made a read
  stale.
- `auditorText` owns each auditor's `<assistant> <model> <effort>` spelling.

The answer is terminal output and retained data, not a phase or an assistant turn. The output
stores the answer (an ending string or the next round's listed auditors in list order), the reason
and the ordered resolved auditor list in the round's final entry.
Each automatic round prints its answer and reason and repeats the reason in the line that ends the
series or opens the next round, so the log and the terminal's last lines both carry the
recommendation.

**Endings.** The series ends on settle, ready or stop, the configured maximum, a failure, an
unanswered ruling, a red watch, a phase change or a stop-after-round request.

- A settle answer ends the series with the settle command to run and leaves the widening plan
  unchanged, for the user to settle or keep widening. Its reason stays in the round.
- A detailing ready answer ends the series with the ready command to run and leaves the settled
  plan unchanged, for the user to mark ready or keep detailing.
- Under [the run](commands.md#the-run) both lines still print and the run records the call itself,
  unless a stop-after-round request is set, in which case the run stops before that call or before
  any next stage.
- A stop-after-round request changes nothing inside the current round: its fix, watch and ruling
  wait finish normally, and it keeps its series answer unless a post-round chained deferral round
  is withheld. Before starting the next round, next scope, post-round chained deferral round or
  next stage of `run`, the runner ends the run as `stopped` with exit code `0` and `interrupted`
  viewer status, naming the due auditors and printing `Rerun:` for `round` and `round-commits`.
  When the request stops before a post-round chained deferral round, the deferral stays open with
  no series answer on the implementation round and the rerun starts with that planning round.
  Existing endings (failure, waiting ruling, red watch, phase change and Ctrl-C) keep their own
  lines, and when the round ends the command anyway nothing is cut short and the run ends as
  `finished`.
- Every automatic series ending on a plan prints the remaining open deferrals or says there are
  none.

### Commit series

Commit targets use the same fixed rules and maximum. An ordinary `round-commits` series has no
lifecycle answer and no watch: the runner stops it or chooses the next round's listed auditors. The
series decision reads one active commit series. The series runner reads the commit data file before
reruns, after restoring an archived series, and the runner reads it after automatic rounds.
[Commit targets](targets-and-files.md#commit-targets) says how each later round's commit set grows.

A commit series started by a seed try (`seed-try-chain.ts`) runs the same automatic series inside
that build's sibling worktree copy, taking `fileAudit.seedTry.auditors` (running per-auditor lanes
side by side when two or more auditors are due in that round) and `fileAudit.seedTry.vetters`,
borrowing `implementationAudit.ruler`, `implementationAudit.merger` (when two or more parallel
audit reports hold findings) and `implementationAudit.watch` (for its independent per-chain glance
and watch after a settled fix) and using the chain's own coder as fixer. When a chain round finishes
with an admitted red watch grade (`StoredWatchResult`) and no series answer, `seed-try-chain.ts`
handles red before the missing-answer check and the automatic round limit, pauses only that chain
with unfinished `red-watch` status and no ending (recording `watchFile` in `try.json`), retains
its handoff and copy and prints the stop notice naming the seed, coder number, watch path and named
build command. On rerun, the chain opens normally from its retained fixes without repeating the
finished round or pausing again on the old grade. Its runner-written round files and round data
stay in `plan-evidence/file-audits/tries/<seed>/` from the start and never move through `active/`
or `commits/`. Any handoff sits in `active/` while the chain runs or is paused and moves to
`plan-evidence/file-audits/tries/<seed>/` when the chain ends or when another chain of the try is
kept.

### Scope lists

A resolved scope list, whether typed or derived from a completed plan's audit ranges, runs one
series per scope in list order, each scope on its own target.

- Each scope opens as its own series: the due opening auditors are chosen again and the round count
  starts over.
- Every ending but `stopped` lets the next scope run unless a stop-after-round request is set, in
  which case the list stops before the next scope, reports `interrupted` with exit code `0` and
  names the scopes that did not run.
- A failure, an unanswered ruling, a red watch, a plan phase change or a stop-after-round request
  ends the whole list and names the scopes that did not run.
- After target resolution, the list is refused beside `--auditor`, which runs one round on one
  target.

### Open deferrals

`open-deferrals.ts` owns one active plan's open set. The automatic series chain, each plan-scoped
implementation audit, every automatic series ending and loop-close all read this owner.

- It selects plan-bound deferrals from every Repo Edu commit by their destination plan, and Repo
  Edu-bound deferrals from that plan's stem commits.
- It removes plan-bound deferrals through plan-repo citations. It removes Repo Edu-bound deferrals
  through citations in Repo Edu history or the plan's stem commits. Each match uses the exact full
  commit ID and position.
- It returns the remaining deferring repo, full commit ID, position, tier, destination and title,
  newest first.

**Deferrals into the plan repo.** An automatic implementation series chains a planning round for
them:

- Before the series starts, the runner computes the open set and chains one scoped planning round
  when the set holds a deferral into the plan repo.
- After each finished implementation-audit round, it computes the set again. It chains the
  planning round only when the series remains eligible to continue to its decision.
- A red implementation watch, a plan phase change caused by the implementation fix or a
  stop-after-round request leaves the deferral open, prints it and stops the series without
  starting the chained planning round (leaving the implementation round with no series answer). A
  chained planning round that is already running when the request arrives finishes normally, and
  the run stops before the next round.
- The chained round receives only those deferrals. It runs before the implementation series
  decision, takes no implementation-series turn and does not count against that series' maximum.
- The chain uses the entry that `defaultAuditor` selects from `planningAudit.auditors`, including
  its model and effort. With `--fast`, it takes the first planning auditor and first planning
  vetter.
- The chained round claims the next number for its own planning target, unless it continues a
  stopped chained round.
- The implementation series ends when the chained round fails, awaits a ruling, changes the plan's
  phase or receives a red watch.

**Deferrals into Repo Edu.** Before each plan-scoped implementation audit, the runner supplies the
open deferrals into Repo Edu to its audit and fix phases.

- Those items add Repo Edu to the judged repo set for their named corrections.
- The audit report opening names each supplied item whose correction already holds. Findings name
  the missing items.
- A clean round cites satisfied items. A fix reads both audit report parts and cites each item it
  applies or drops.
