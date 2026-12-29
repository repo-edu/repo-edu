# Audit round

This file defines terms for planning and implementation audits, file splits and
the runner. Words defined in the home policy's Planning vocabulary (such as
round, watch, glance, episode, handoff, settle and stem) stay there. Every
report kind is named in full; bare "report" means any kind.

## Phases and roles

- **Run**: one execution of a runner command, from its start in a terminal until
  the runner exits. The `run` time in a status stamp is its assistant time. The
  `run` command takes a topic from requirements or an active plan through
  the remaining stages up to close.
- **Phase**: two senses. A round phase is one assistant session or runner
  command (audit, vet, rebuttal, merge, ruler, fix, watch, implementation step,
  plan design, plan pick, design, pick, close or try report). A plan's phase is
  widening or detailing, shown by its filename.
- **Session**: one conversation with an assistant, which the assistant keeps
  under a session ID. A fresh session starts with no earlier turns and knows
  nothing of other sessions. A resumed session continues after its earlier
  turns, in a new assistant process.
- **Turn**: one unbroken stretch of work by a session, from a message it
  receives until it stops and returns. A phase's session normally takes one
  turn, started by the phase prompt. A later message starts another turn of the
  same session: the user's reply to a ruling, the runner's return of a ruler to
  its sources or a report from background work the session started.
- **Assistant**: Claude, Codex or Gemini, with its installed program (`claude`,
  `codex` or `agy`). A selection names one.
- **Assistant process**: one running copy of an assistant's program. The runner
  starts one for a phase's session and another each time it resumes that
  session. The runner takes a result only from the last turn of a process that
  has exited.
- **Auditor**: the selection running an audit, its session or any entry on the
  auditor list. The auditor never defends its own audit report; the rebuttal
  does.
- **Vet**: the phase in which the panel checks an audit report independently
  from fresh contexts, returning one verdict per finding. Names the phase only,
  never one panel member.
- **Vetter**: one entry of a vetter list (from a work class, the file audit's
  settings block or the seed try's settings block) and its session. It checks
  every audit report that its list covers unless excluded from vetting its own
  implementation audits, and never reads another vet report.
- **Panel**: all vetters of the target's vetter list checking one audit report
  side by side, excluding the auditor's assistant on implementation workflows
  when listed in the self-vet exclusion setting. With `--fast`, only the first
  eligible vetter checks the report.
- **Rebuttal**: the phase answering every non-accept vet verdict, its session
  and its answers. It always runs as a fresh session on the auditor's model and
  effort, and is skipped when every vetter accepts every finding.
- **Ruler**: the phase naming the winner of each C or D contest or split, its
  selection and its session. Each audit level names one; it runs read-only
  between rebuttal and fix in a session that wrote no round reports, and may
  leave an open choice for the user.
- **Coder**: one entry on either settings coder list. The general coder list
  assigns the next coder in turn when a plan is declared ready to implement
  every step and fix its implementation audits; the seed try's coder list names
  the coders that each build a try side by side.
- **Fixer**: the selection running a round's fix. Planning audits and plan-only
  commit audits use the planning fixer; implementation audits use the plan's
  coder; a try chain uses its build's coder; other commit audits with any Repo
  Edu commit and file rounds use the first coder.
- **Implementer**: the session that implements one plan step or runs one build
  of a seed try.

## Findings, verdicts and rulings

- **Contest**: a rebuttal disputing a vetter's verdict on evidence that vetter
  can read. Serious (audit or vetter graded A or B) goes to the user; other
  contests go to the ruler.
- **Split**: three senses. A panel split is two vetters with different verdict
  words, or both revising while the rebuttal does not agree with both (serious A
  or B goes to the user, other splits to the ruler). A plan split divides one
  topic into peer plans. A file split divides a source file by moving top-level
  statements per its move list.
- **Referral**: a vetter verdict sending a finding to the user's ruling. It is a
  claim about evidence that a later phase may overturn.
- **Ruling**: a decision left to the user and the request asking for it. The
  runner asks the questions the reviews leave before the fix; a fix or implementer writes
  a ruling document for new questions, the user answers with a free-text reply
  in a ruling chat and the same session resumes.
- **Choice**: what the fix does for a user's call (an unoverturned referral, a
  ruler open choice or a merged file-audit disagreement on whether a fault needs
  a plan or on keep versus drop), given in the pre-fix ruling chat. It credits
  no reviewer and is not stored, so a stopped round asks again.
- **Ruling paragraph**: a paragraph inside a plan decision recording date,
  round, finding or open item, weighed options and answer. It stays a plan
  decision that a later round may change with a new fact.
- **Open item**: one numbered decision in a ruling still needing the user's
  answer.
- **Evidence record**: a judging session's account per disputed point or open
  choice of each side's claim, the opened source and place, the passage read and
  what it settles. Unchecked claims are marked and carry no conclusion; rulings,
  ruling chats and ruler reports each keep one.
- **Deferral**: an accepted correction outside the judged repo set, recorded in
  the commit body until a later destination-repo round cites and applies or
  drops it.
- **Judged repo set**: the repos a round judges and may change (plan repo, Repo
  Edu or both), named in the audit report's opening.

## Reports and files

The runner writes the four round reports from phase results.

- **Audit report**: the audit's document naming the target, judged repo set and
  findings.
- **Vet report**: one vetter's document giving one verdict per finding.
- **Rebuttal report**: the rebuttal's document answering every non-accept
  verdict by vetter tag.
- **Ruler report**: the ruler's document with an evidence record, winner and any
  open choice per finding.
- **Phase result**: the structured object an unattended phase returns (`finished`,
  `failed` or `needs-ruling`) with its phase fields.
- **Settling line**: a widening phase's advice to settle or keep open with a
  one-line reason, ending the audit report or following the fix's closing note.
- **Evidence repo**: the private sibling checkout `plan-evidence` holding live
  round files (`active/`), closed plan rounds (`archive/`), completed commit
  series (`commits/`), file splits (`splits/`) and file audits (`file-audits/`).
  Only the runner commits it.
- **Round folder**: `plan-evidence/active/`, holding live round files. The plan
  checkout's `active/` holds plans and briefs only.
- **Round file**: any file written into the round folder by a round, plan init,
  plan step, close or yield review (report, ruling, log, design or handoff).
- **Phase file**: a round file written by one phase of a numbered round, named
  by target, round number, order and kind.
- **Claim**: the empty round file reserving a round number before phases run.
- **Marker**: two senses. A marker commit records a lifecycle point (`ready`,
  `implemented` or `closed`) with no other work. A marker file is an empty round
  file recording a `settle` or `reopen`. Text that could mean either says marker
  commit or marker file.
- **Round data**: the checked machine files storing round settings, phases,
  findings, outcomes and series answers for plan rounds, implementation rounds,
  commit series and file rounds. Plan round data moves beside the archived plan
  at close.
- **Model read-out**: the runner's comparison of auditors, vetters and coders
  built from round data and Git histories. It starts no assistant and writes
  nothing.

## Selections and settings

- **Selection**: an assistant, model (or family alias) and effort named in
  runner settings.
- **Launched selection**: the settings selection before alias resolution,
  recorded by every phase. It differs from the audit's resolved selection, which
  the series rules match against listed auditors.
- **Work class**: planning or implementation, which selects the audit level.
  Plan rounds and plan-only commit audits are planning; implementation audits,
  commit audits with any Repo Edu commit and file rounds are implementation (a
  file round takes its auditor list, vetter list and merger from the file
  audit's settings block, and a try chain takes its lists from the seed try's
  settings block).
- **Audit level**: runner settings for one work class: auditor list, vetter
  list, ruler, merger, watch writer and (for planning) fixer.
- **Auditor list**: the ordered auditors of a target: a work class's audit level
  or the seed try's settings block (whose due entries an automatic series runs
  side by side), or
  the file audit's settings block (whose auditors read a file side by side in
  one round). With `--fast`, an automatic series uses only the first entry
  of its work class.
- **Listed auditor**: one entry on the target's auditor list; on a series target
  each needs a current read before an automatic series ends, and in a file audit
  each reads the file side by side in the same round.
- **Tier**: two senses. A finding's tier is its grade (A to D). A model tier is
  the base, top or unlisted letter in a commit capability tag.

## Series

- **Automatic series**: consecutive rounds on a plan or commit target where
  fixed series rules pick the next round's listed auditors (every listed
  auditor without a current read, side by side) or end the series. It runs
  whenever `--auditor` is not passed.
- **Commit series**: a series targeting commits rather than a plan, adding
  landed fixes each round. It has no close (files move to `commits/` and return
  on re-audit). Its `commit-` label of initial short IDs names the series files.
  It also opens the commits outside a seed try. A try chain uses the try form
  for its commits.
- **Current read**: a listed auditor's audit started after the latest
  scope-changing event (init, settle, reopen, plan step or off-round plan edit)
  and after that auditor's own latest real-bug fix on the target.
- **Real bug**: an accepted finding grave enough to keep its auditor reading
  again: A in widening; A or B in detailing, implementation or commit series.
  On a merged round, a kept merged entry of real-bug tier counts as a real bug
  for every auditor joined in it; other listed auditors' reads stay current.
- **Read floor**: the point where every listed auditor has a current read and an
  automatic series ends with its series answer.
- **Series answer**: the runner's post-round decision with reason (settle,
  ready, stop or the next round's listed auditors), stored in round data.
- **Chained round**: a scoped planning round added to an automatic
  implementation series for open plan-repo deferrals, claiming its own planning
  round number.
- **Stopped round**: a round ending `failed`, `interrupted` or
  `awaiting-ruling`. When it is the target's newest round and its audit result
  and audit report still exist, it can continue with the same number and files.
- **Chain**: one succession of rounds and handoffs along one branch of history.
- **Parallel round**: one audit round in which two or more auditors read the
  same head side by side in independent lanes (`Audit -> Vet -> Rebut -> Rule`),
  followed by an optional merge when two or more reports hold findings, one
  combined ruling wait and one fix.

## Plans and steps

- **Hosting repo**: a repo whose files a plan step changes, named in its host
  sentence (up to two).
- **Hosted share**: one hosting repo's part of a plan step, landed as one step
  commit.
- **Step scope**: one plan step or an increasing range of steps.
- **Audit range**: a step scope from a plan's audit ranges sentence, audited in
  order after implementation followed by the full range.
- **Plan brief**: an uncommitted reading aid for one plan, never read by rounds.
- **Listed file**: a doctrine file on the runner's protected list. Behavioural
  changes land only in a plan step or its implementation-audit fix; wording
  changes land in a chat's off-plan commit.
- **Failure record**: the plan repo's root file holding one entry per failure
  the doctrine prevents. Plans changing listed files and their audits check
  against it.
- **Case record**: the plan repo's root file holding priced five-answer cases of
  doctrine rules, cited by label beside each rule.
- **Failure-record check**: the section in a listed-file plan naming which
  failures it fixes (and why prior text failed) and which it could bring back
  (and why each holds).
- **Yield review**: a hand-run rating of each plan decision's user benefit
  against complexity, with optional vet, rebuttal and final reports. It
  allocates no round and lands no commit.

## Plan design from requirements

- **Plan init**: the stage that creates a plan from requirements, on its own
  with `pnpm audit-round init <stem>` or at the start of `run`. It selects the
  topic's current requirements and original-statements files once from the
  round folder, runs every configured plan designer side by side, saves all
  finished designs together under `<stem>-init-<call>-design-<n>.<tag>.md` and
  starts the plan picker with that call's designs.
- **Requirements file**: one contributing chat's
  `<stem>.requirements.<chat>.md` in the round folder describing the problem,
  wanted behaviour and limits without proposing a solution, updated in place so
  the topic keeps one current set.
- **Original-statements file**: one contributing chat's picker-only
  `<stem>.statements.<chat>.md` in the round folder holding solution-naming
  user statements or evidence kept apart from plan designers and handed to the
  plan picker alone.
- **Plan designer**: one entry in `planDesign.designers` and its fresh
  read-only `plan-design` session answering the four questions (structure,
  behaviour, choices and feasibility) from the topic's current requirements
  files alone.
- **Plan picker**: the `planDesign.picker` selection and its fresh `plan-pick`
  session comparing one plan init call's saved independent designs alongside
  the current requirements and original-statements files, completing the
  initial plan and committing `<stem>/init` (or stopping before writing on an
  unresolved product choice).

## File splits

- **Split label**: `split-` followed by the percent-encoded filename and the
  first five characters of a hash of its path, identifying a source file in its
  split commit subjects.
- **Design session**: one designer's independent whole-file read returning
  numbered moves, fine or blocked.
- **Designer list**: ordered settings entries designing the same split, each
  with a selection and `normal` or `coarse` density.
- **Pick**: the phase judging named designs and choosing one, repairing
  factual faults or returning no-split.
- **Picker**: the selection and fresh session running pick without having
  written any of the judged designs.
- **Pick report**: the picker's judgement on each design, its choice and the
  facts behind any repair.
- **Design data file**: the per-source record in the evidence repo naming each
  numbered design's writer, model and effort. A designer's entry also records
  its position in the designer list and its density.
- **Move list**: a saved design in `plan-evidence/splits/<source path>/` giving
  source path, hash, area, line count and either each target file's
  responsibility and top-level statement ranges or a no-split reason.
- **Split result**: the outcome a split call ends with, printed as its result
  word and a message (made split, `designs-saved`, chosen design, fine,
  blocked, skipped or failed checks).
- **Split record**: a judged source file's latest entry in the evidence repo's
  shared split record file, holding its result (`made`, `fine`, `blocked` or
  `checks-failed`), a blocked result's cure, its line count and its message. A
  split run or apply writes it. A shipped plan's close can record `fine` when
  its redesign settles the split.
- **Blocked file**: a source file whose split record says `blocked`. Moves of
  complete top-level statements cannot divide it as it stands, or the move tool
  refused its chosen move list. The record names the cure and its message says
  what stands in the way.
- **Cure**: the one change that would let a blocked file be split, named by one
  word in the design, the split record and the split result. `lift` names a
  lift, `plan` a redesign that needs a plan and `tool` a fault in the statement
  move tool.
- **Lift**: a hand edit that keeps behaviour and makes a seam a complete
  top-level statement. No state changes its owner and no other file changes
  what it calls, passes or reads, so a chat can make it.
- **Selector**: a word that stands in for a source path in a split command and
  takes the biggest file of a list. `next` takes from the files due for a
  split. `next-retry` takes from the files that wait for a retry: those whose
  split record says `blocked` or `checks-failed`.

## File audits

- **File target**: one standing Repo Edu source file audited outside a plan or
  commit range, with no plan, ready gate, coverage table, deferral or watch.
- **File audit**: one round on a single source file with no automatic series,
  glance or watch: every listed auditor in the file audit's settings block
  reads the file side by side, each report with findings runs its own vet and
  rebuttal, a merge joins multi-report findings, one fix applies no-plan
  findings and returns seeds and the runner writes the file's record.
- **File round**: the single audit round of a file audit, using the file audit's
  workflow, merge workflow, settings block and seed rules.
- **Merge**: the fresh read-only phase in a multi-auditor round (planning,
  implementation, commit or file), run after each report's review and optional
  ruler when two or more audit reports hold a finding, that groups findings
  naming the same cause into one numbered list with a reason per multi-finding
  group, dropping nothing, writing no correction and deciding no contest, split,
  referral or plan answer.
- **Merger**: the selection in the target audit level's settings block
  (`planningAudit.merger`, `implementationAudit.merger` or `fileAudit.merger`;
  seed-try chains borrow `implementationAudit.merger`) and the fresh read-only
  session running the merge phase; its capability tag credits a fix commit
  landed after a merge.
- **Merge report**: the runner-written document from the merge phase's result,
  giving each merged entry, the report findings it joins and the reason why each
  multi-finding group is one fault.
- **Merged list**: the single numbered list of faults built by the merge phase
  from all non-empty audit reports of a multi-auditor round, whose merged entry
  numbers are used by the ruling wait, the fix's commit record bullets and (on a
  file round) the returned seeds.
- **Merged entry**: one numbered fault in a merged list, joining one or more
  report findings of the same cause.
- **Merge entry**: the extra round-data entry in a multi-auditor round that
  holds the merge phase, the merged list, the fix phase, any landed fix commits
  and (on plan targets and seed-try chains) any watch phase, admitted chain
  watch result and series answer, while each auditor's report keeps its own
  single-report round entry.
- **Direct fix**: a fix commit landed by a file audit (changing code without a
  plan and without an automatic commit audit), which the runner highlights in
  its own notice with the command to audit that commit.
- **Seed**: two senses. In a file audit, a kept finding that needs a plan (its
  correction changes state ownership, what other files call, pass or read, or a
  listed file), stored in the file-audit record with a name, a scope and its
  repo-relative file paths so a chat can open a plan from it; it designs
  nothing and holds no done-test. The runner names a finished file audit's
  seeds in its own notice with the command that tries each. In a watch, a red
  watch's brief for a targeted fix plan.
- **File-audit record**: one read source file's entry in the evidence repo's
  shared file-audit record file, holding its result (`sound` or `findings`),
  audited head, line count, fixed-finding count, landed fix commits, stored
  seeds and each auditor's counts.
- **File-audit label**: `file-` followed by the percent-encoded filename and the
  first five characters of a hash of its path, opening a file round's fix commit
  subject before `/file-audit` and stamped by the commit hook.
- **Coordinator**: in a file audit's due list, a non-test source file that
  imports more files of its area than files of its area import it (counting a
  file that none imports when it imports at least one, and passing
  re-export-only files through).
- **Width order**: the default `file-audit` order, also used when `--area`
  matches several IDs. Primary areas take turns, sorting unread files by
  place inside the primary area first and line count second.
- **Depth order**: the `file-audit` order when `--area` matches one primary
  or cover area. It takes unread files in that area, coordinators first and
  biggest first within each group.

## Seed tries

- **Try**: one side-by-side run on a stored file-audit seed, started by
  `file-audit build`, where every coder in the seed try's coder list builds a
  fix from the same start commit in its own copy of Repo Edu without a plan and
  gets its own try chain of commit-series rounds.
- **Build**: one coder's implementation session fixing a seed in its own copy of
  Repo Edu. It follows the implement workflow with the seed as its brief and
  lands one commit without a plan.
- **Try form**: the opening the hook writes on a seed try's commit. The
  series label still names the chain's round files and data. A build uses
  `<seed>/try-<n>-build-<i>`. Its audit records add `-audit`. The two numbers
  identify the try and the build even after `keep` copies the commits.
- **Try chain**: one build's automatic commit series inside a seed try, running
  in that build's copy under the three series stop rules with the seed try's
  auditor and vetter lists, the implementation audit level's ruler, the
  implementation audit level's merger when two or more parallel audit reports
  hold findings, the implementation audit level's watch writer for its
  per-chain glance and watch after settled fixes (saving `-9-watch.<tag>.md` in
  the try's folder and storing the admitted watch result on the fix-owning
  round-data entry) and the build's coder as fixer. When a round finishes with
  an admitted red watch grade, only that chain pauses with unfinished
  `red-watch` status and no ending while siblings continue; rerunning opens
  normally from its retained fixes without repeating the finished round or
  pausing again on the old grade. Its runner-written round files and round data
  stay in the try's folder outside `active/` and `commits/`; any handoff sits in
  `active/` while the chain runs or is paused and moves to the try's folder when
  the chain ends or when another chain of the try is kept.
- **Copy**: a Git worktree of `repo-edu-tries` beside Repo Edu, installed for
  one coder's build and try chain. Its branch `<seed>/try-<n>/build-<i>` starts
  at the try's start commit. A keep or a new try removes the copy and its
  local branch once the archive holds the build.
- **Archive entry**: one commit on `repo-edu-tries/main` for a try that ended
  with a report or an early keep. Its first parent leads to the previous
  history of `main`. Its other parents lead to the last commit of each build
  that made one. The files on `main` stay the same.
- **Start commit**: the Repo Edu `HEAD` commit captured when a try begins, from
  which every copy of that try starts so every coder works from the same code.
- **Current try**: the highest numbered try of a seed with a try record. The
  runner uses it for commands and counts. Earlier reports stay in their own
  folders.
- **Try record**: the checked `try.json` in
  `plan-evidence/file-audits/tries/<seed>/try-<n>/`.
  It holds the seed as given, the start commit, each
  coder's build and try-chain state (including `red-watch` pause state with its
  watch filename), series label, landed commits, runner phase counts, the
  report session's results and the kept commits once a chain is kept.
- **Report session**: the fresh read-only session on the seed try's first
  auditor started by the runner after every chain of a try ends, reading every
  copy against the seed and start commit to report six fixed parts (seed steps,
  one shared list of fault parts, origins of kept tier A and B findings, product
  choices, out-of-scope changes and test cases by kind plus untested fixed
  parts) without ranking or recommending.
- **Try report**: the Markdown comparison written beside the try record and
  printed when a try finishes, joining the runner's phase counts with the
  report session's results and giving no rank or recommendation.
- **Test-case kind**: one of the five fixed classifications the report session
  assigns to each added or changed test case in a try (`behaviour`, `guard`,
  `literal`, `fixture-update` or `weak`) so builds can be compared on test
  quality.

## Viewer and terminal output

- **Lane**: one parallel branch in a watched run, shown in the viewer's slim
  lane bar whenever a level has two or more branches (otherwise the bar hides
  and the reading pane takes the full width). In a seed try with two or more
  coders, each coder's build and chain has a `chain-<i>` entry (`C1`, `C2`,
  …) followed by `Σ` once a try report starts, and the round strip lists the
  selected coder's rounds (or the report rounds under `Σ`). Inside any shown
  round with two or more parallel auditors (including a multi-auditor seed-try
  chain round, where the audit lanes indent under the selected coder), each
  auditor with output gets an `auditor-<i>` entry (`L1`, `L2`, …) for its
  `audit`, `vet`, `rebut` and `rule` phases, followed by `Σ` once shared
  phases (`merge`, `fix` or `watch`) start. A single-lane round uses the
  `default` lane with no lane bar.
- **Terminal line kind**: the split of every runner terminal write into a
  **milestone** or a **detail**. A **milestone** is a short progress or action
  line kept while attached to the viewer: opening boxes, phase start blocks,
  closing stamps, phase endings, runner steps, warnings, ruling notices,
  direct-fix notices, seed notices, closing lines and runner messages. A **detail** is
  full-output text dropped from an attached terminal while kept in the log and
  transcript: models tables, session and model lines, pre-text stamps, assistant
  Markdown, watch documents, diagnostics, tool lines and try-report Markdown.
- **Attached output**: the reduced terminal output a long-running command prints
  while connected to the standing local viewer. It prints the viewer address
  line and every milestone unchanged, and omits detail lines and the live bottom
  status bar. Durable log and transcript files stay complete, and `--plain` or
  an absent viewer keeps full plain terminal output.

## What binds a round

- **Fixed input**: something an ordinary finding cannot change. There are four
  kinds: boundary entries, user decisions, shipped plan decisions and landed
  steps.
  1. Boundary entries, user decisions and landed steps change only through the
     user: report a premise error with new evidence.
  2. A shipped plan's decision changes only when the plan's **Baseline** names
     the narrowing or reversal with new evidence (settling like a plan decision;
     unnamed changes are findings against the plan).
- **User decision**: a numbered entry in **Product constraints** carrying its
  date and the user's words. It is a fixed input; an entry missing either is not
  a user decision.
- **Plan decision**: a plan's own choice with its reason in **Decisions**. It is
  not a fixed input and rounds may change it; once shipped, it becomes a shipped
  plan's decision.

## Finding ratings

- **Reach**: who meets the harm: an end user or the developer.
- **End user**: a person using the shipped desktop or CLI program. Includes tool
  faults that produce a wrong shipped program.
- **Developer**: the person building Repo Edu and running developer-only tools
  (also "the user" who rules on rounds). Covers tool-only faults and rework.
- **Rarity**: how many independent rare conditions must hold together:
  `ordinary` (0), `rare` (1), `very-rare` (2) or `extremely-rare` (3+). A
  platform breaking its own contract counts as two.
- **Harm**: how bad the harm is for the person reached: `low` (ordinary action
  undoes it), `medium` (needs real work) or `high` (irreversible or invisible).
  Carried only when rarity is not `ordinary`.
- **Complexity**: net change in whole maintenance burden (high reduction through
  none to high increase), measuring future upkeep rather than change effort.
- **Growth pattern**: an evidence-backed way planning grows unasked designs,
  listed in the plan repo's growth-patterns file. Every finding names matching
  patterns or `none`.
- **Burden mark**: the leading `growth-<level>` or `pruning-<level>` word before
  a commit's severity sequence giving its whole net maintenance-burden change.
