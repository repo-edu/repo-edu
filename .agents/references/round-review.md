# Round review protocol

This reference owns post-audit review and reconciliation shared by round phases
in Repo Edu and the sibling plan repo: head drift, vet checks and verdicts,
rebuttal grounding and answers, ruler duties and reconciliation. The
[shared round protocol](round-protocol.md) owns core finding tiers, evidence
rules, ratings, real choices and runner results. The
[implementation protocol](implementation-protocol.md) owns judging deviations,
implementation settlement and shared implementation forms. Read this file from
the Repo Edu checkout; plan-repo workflows reach it at
`../repo-edu/.agents/references/round-review.md`.

## Head drift

Vet, rebuttal, ruler and fix compare each audited head in the audit report opening with the
current short HEAD in that repo. Check each repo independently when the audit
report judges both. When a head differs, list the files changed since the audited head
and inspect the intervening diff for the artifact and every source a finding or
verdict relies on.

Judge against current HEAD even when the tree moved. A quotation mismatch
explained by that diff is a claim about earlier text, not a grounding failure.
Each phase owns its response when current text changes or resolves a finding.

## Vet checks

The vet is read-only and lands nothing. It runs no command that changes a
tracked file, including formatters. Its verdicts inform reconciliation;
corrections belong to the phase that completes the round. This separation keeps
the independent check from applying its own proposals.

Every vetter of the round's panel checks the findings from a fresh context, whichever assistant
wrote the audit report. It reads the audit report and its sources, never another vetter's vet
report, so each verdict stays independent.

Whether a finding is a good idea is not an axis: a finding can be appealing and
still unauthorised. A finding that changes what a plan holds is the exception,
under the shared planning rules'
[The vet's check](../../../plan/.agents/references/planning-rules.md#the-vets-check).

Check the trade under [Finding explanations](round-protocol.md#finding-explanations). The prose
may carry the whole explanation. Verify the simpler mechanism, cost, benefit
and any claim that the choice is settled against their sources. Return Revise
for missing substance, not for missing labels or separate parts. When the
correction is the simplest mechanism, verify that claim and its cited boundary
or decision. A finding that changes what a plan holds follows the shared
planning rules'
[Changes to what a plan holds](../../../plan/.agents/references/planning-rules.md#changes-to-what-a-plan-holds).

Check the finding's ratings against its cited evidence with one question: does
the evidence put the finding in a raised cell of
[What a round raises](round-protocol.md#what-a-round-raises)? [Vet verdicts](#vet-verdicts) says
which verdict a rating value read differently takes. A choice about cost that
is real under [Real choices](round-protocol.md#real-choices) goes to the user's ruling; the vet
never settles it. When that section settles the choice, the verdict carries the
winning option as the correction.

## Vet verdicts

Return one verdict per finding number in the supplied schema. The runner writes
the verdicts in audit report order and includes each finding's original tier.

- **Accept** keeps the finding as written. It may carry a note that the fix
  reads and the rebuttal need not answer.
- **Revise** means the fix should land something else: the vetter's correction,
  or its change to the defect's scope, evidence or tier, changes what the fix
  lands. State the corrected tier, evidence or correction in a few short
  sentences.
- **Drop** states why the finding does not stand.
- **Needs user's ruling** identifies a real choice or supported decision change
  that the vetter cannot settle.

A change that leaves the landed result the same, such as clearer wording or an extra source, is an
Accept with a note. A Revise is the vetter's claim about what should land, and the split rule under
[Reconciliation](#reconciliation) tests that claim against the other vetters of the panel. Wording
advice written as a Revise would read as a disagreement about what lands.

A rating value the vetter reads differently from the audit report, for reach, rarity or harm, is
such a change: an Accept with a note. The audit report's values stand in the record. Two exceptions
change what the fix lands:

1. The vetter's values put the finding in a "not raised" cell of
   [What a round raises](round-protocol.md#what-a-round-raises). The verdict is Drop.
2. The vetter's rarity changes the correction through case 2 of
   [Real choices](round-protocol.md#real-choices). The verdict is Revise, and it carries the winning
   option as the correction.

A contest or split on such a Drop keeps its judge under [Reconciliation](#reconciliation): the ruler
on a C or D finding and the user on an A or B finding. So does a revision that adds a correction for
a harm in a "not raised" cell, which What a round raises forbids: the rebuttal contests it. The
judge reads the ratings against that section's table. A vetter never refers a rating to the user,
because a rating states a fact and [Real choices](round-protocol.md#real-choices) sends only a
choice about cost to the user.

Without the note rule, each rating value a vetter reads differently could become a split or a
contest, and three rating tokens give more of them. Case:
[`rating-note`](../../../plan/CASES.md#rating-note).

Use the explanation field for the reasoning behind each verdict.

## Rebuttal grounding

Read the audit report end to end, then every supplied vet report. Follow
[Head drift](#head-drift) and say where a moved file changes an answer.

Carry accepts forward without fresh source reads or individual answers. For
revisions, drops and ruling items, read the source the verdict rests on
yourself: the named file, its covering test, the plan decision or boundary and
the episode's commit bodies where the vetter calls a departure unrecorded. Do not
trust the audit report's or vet report's quotation. Read `../plan/BOUNDARIES.md` and
`../plan/GROWTH-PATTERNS.md` when a verdict invokes them.

## Rebuttal answers

Answer every revise, drop and ruling verdict of each vetter in the supplied
schema. One rebuttal answers the whole panel, so its answers to different
vetters on one finding stay consistent. When an answer agrees with a revised
tier, its explanation names the new tier and the fix records it.

- **Agree** keeps the verdict. Agreement with a revision carries the revised
  correction in full so the fix has one text to apply. Agreement with a drop
  needs no explanation unless another note helps the fix. Agreement with two
  vetters' revisions of one finding leaves the choice between them to the fix.
- **Contest** says what the vetter misread. Quote the evidence, name its file and
  line or plan section and state what the verdict should have been. Contest
  only on evidence the vetter can read. A disagreement of taste is agreement with
  a note. Contest a referred choice when [Real choices](round-protocol.md#real-choices) settles
  it, naming the winner and the evidence for every cost.
- **For user's ruling** keeps a real choice or plan-decision question open.
  State the audit report's position and evidence briefly and never settle it here.

## Ruler duties

The ruler names the winner of each contest or split that
[Reconciliation](#reconciliation) gives it. It runs after the rebuttal and before the fix, in a
session that wrote none of the round's reports and applies none of its corrections. It is read-only
and lands nothing; it runs no command that changes a tracked file. It reads the audit report, every
vet report and the rebuttal report, follows [Head drift](#head-drift) and works each finding it was
given in the [Reading order](../skills/fix/references/ruling.md#reading-order) of `ruling.md`. The
supplied schema holds the points, sources, winners and open choices. Three duties
are the ruler's own:

1. **Open each source by the name its field gives it.** Open each source with a tool call that
   holds the name as typed: a file read by
   its absolute path, or a command that holds the path or the six characters. A file the runner
   supplied whole in the first prompt is open already. A read that names a file relative to a repo
   or to an earlier `cd` does not count; read the file again by its absolute path.
2. **Name the winner in the winner words.** Each entry names `report`, one or more vetter tags or
   `neither`, with a one-line reason. A winner that names vetter tags means those vetters' verdicts
   were right.
3. **Keep to the limit of [Real choices](round-protocol.md#real-choices).** Name the winner the
   evidence supports. When a real choice remains, do not choose: name the vetter that referred the
   finding, or `neither`, and state the choice in the entry's open-choice field. The runner asks the
   user that choice before the fix, and the winner stays the ruler's. A change to a fixed input
   stays a premise error for the user.

The runner checks each source against the ruler's actual tool calls and the
files supplied whole in the first prompt. It excludes the call that returns the
result because that call repeats every source name. The check matches plain
text. A file read logs its absolute path. A shell command logs its text as
typed, which may name a path relative to an earlier `cd`. Both repos can have
the same relative path, so it could match the wrong file. The runner sends the
ruler back once to open what it missed. A second miss fails the round. Return
the complete result under [Runner result](round-protocol.md#runner-result).

Without this rule, a ruler can fill its record from the quotations in the reports, and the winner
lands on text nobody opened. Case:
[`ruler-source-check`](../../../plan/CASES.md#ruler-source-check).

## Reconciliation

Build the outcome from every vetter's numbered verdicts, the rebuttal's
answers and the ruler's winners, accounting for every finding. An accept stands without a rebuttal
answer. Present agreed verdicts, decisions on contested verdicts and items for
the user's ruling.

Every contest and every split gets a winner from a judge that is no party to
it. One rule names the judge, in every round and in both work classes:

1. A contest is the rebuttal contesting one vetter's verdict.
2. Two vetters of the panel split on a finding when their verdict words differ, or when both revise
   and the rebuttal does not agree with both. Two vetters that both write `Needs user's ruling` do
   not split, because both already send the finding to the user.
3. A contest or split is serious when the audit report or a vetter graded its finding A or B. The
   user names the winner of every serious contest and split.
4. The ruler names the winner of every other contest and split, on a C or D finding, under
   [Ruler duties](#ruler-duties). It runs before the fix. In a round that also holds a serious
   contest or split, the user then rules on the A and B findings only.

The grade is the highest any side gave, so one side alone cannot lower a finding out of the user's
reach. A split needs a judge because the rebuttal agrees easily, so its agreement cannot say which
vetter was right. A contest needs one because the fix applies the corrections and the rebuttal
answers for the audit report, so neither judges a dispute fairly. Two revisions the rebuttal agrees
with are no split: both vetters and the rebuttal then hold that the audit report's correction was
wrong, and only the choice of the new correction is left. The fix makes that choice from the
evidence and gives its reason, as it does for any two different changes the rebuttal agrees with.

The fix applies every winner without deciding it again, whoever named it, and never picks a side in
a contest or split itself. A winner that names vetter tags applies those vetters' verdicts. Never
re-argue an agreed verdict.

Before the fix starts, the runner asks the user every question the reviews leave, in one wait:

1. the winner of each serious contest or split
2. a choice on each finding that a vetter refers or the rebuttal answers for the user's ruling, when
   no contest or split disputes it
3. a choice on each finding whose ruler entry names an open choice

The ruling chat reads the round's reports and the sources behind them, explains each question and
recommends an answer under [Answering a ruling](../skills/fix/references/answer.md). A winner is one
of:

1. `report`: the audit report's finding stands as written.
2. One or more vetter tags: those vetters' verdicts were right, and the fix applies
   them.
3. `neither`: no side was right, such as when a third correction holds.

A winner needs a one-line reason and is retained on the finding. The runner refuses a tag outside
the round's panel, because a stored winner must name a verdict on the finding. A choice says in the
user's words what the fix does. It credits no reviewer, so the runner passes it to the fix and
stores none, and a stopped round asks it again. A winner may carry a choice when the winning side
leaves one open. An agreed revision or drop asks nothing, and a referral that a contest or split
overturns reaches the user only through its judge. The fix receives every contest and split with
its winner, and every choice, from its first call.

When every verdict is Accept and no rebuttal exists, present the findings as agreed by the auditor
and every vetter.

The user rules by exception: a go on the presented outcome accepts it, and a
reservation reopens the named item. Ground a reopened item before answering it.

A real cost choice needs its own answer even when the round is otherwise
accepted. Apply [Real choices](round-protocol.md#real-choices) before presenting it. A settled
choice is presented like a decided verdict. When the user picks the simpler
mechanism, that becomes the finding's correction. When the ruling changes a
plan reason, carry the correction and reason as a cross-repo finding so it is
applied or deferred without re-derivation.

The fix that writes the plan change records the ruling once under the planning
rules' [Recording a ruling](../../../plan/.agents/references/planning-rules.md#recording-a-ruling).

1. When the plan repo is in the judged repo set, this round's fix records the
   ruling with the change.
2. When the change is deferred, the finding also names the round and the
   finding or open item the user answered. The planning fix reads that item's
   entries in the round's reports and the answer in the round file.

When the user keeps the machinery, the record carries the ruling and reason.

A cross-repo finding left open by the audit report goes to the user here. Carry the
answer and reason in the deferral, or keep the choice open when the user does
not rule. Never choose for them.

The route's approval rule grants the settled corrections. Planning uses the
[planning round completion rules](../../../plan/.agents/references/planning-rules.md#round-completion);
implementation uses its fix invocation's grant. The fix stops for a ruling only on a decision the
runner did not ask before it:

- a real choice still sent to the user, such as one that a change in the repository, a rebuttal's
  note or an open cross-repo finding raises
- a drift correction that changes a finding

When nothing is open, state one outcome per finding and apply it. An undirected
cross-repo choice outside the judged repo set does not block the fix. Keep it open in
the deferral and apply the settled findings.
