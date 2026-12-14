# Round review protocol

This reference owns post-audit review and reconciliation shared across Repo Edu
and the plan repo: head drift, vet checks and verdicts, rebuttal grounding and
answers, ruler duties and reconciliation. Core rules live in
[round-protocol.md](round-protocol.md); implementation-only rules live in
[implementation-protocol.md](implementation-protocol.md). Plan-repo workflows
reach this file at `../repo-edu/.agents/references/round-review.md`.

## Head drift

Vet, rebuttal, ruler and fix compare each audited head in the audit report
opening with current short `HEAD` in that repo, independently when both repos
are judged. When a head differs, list files changed since the audited head and
inspect the diff for the artifact and every source a finding or verdict uses.

Judge against current `HEAD` even when the tree moved. A quote mismatch
explained by that diff is a claim about earlier text, not a grounding failure.
Each phase owns its response when current text changes or resolves a finding.

## Vet checks

The vet is read-only, lands nothing and runs no writing commands (including
formatters), keeping the independent check from applying its own proposals.

Each panel vetter checks the audit report from a fresh context regardless of who
audited, reading the audit report and its sources but never another vetter's vet
report.

Whether a finding is a good idea is not an axis: an appealing finding can still
be unauthorised. The exception is a finding that changes what a plan holds under
[The vet's check](../../../plan/.agents/references/plan-changes.md#the-vets-check).

Check trade explanations under
[Finding explanations](round-protocol.md#finding-explanations) (prose may carry
the whole trade). Verify the simpler mechanism, cost, benefit and settlement
claim against sources; return `Revise` for missing substance, not missing
labels. When the correction is claimed to be the simplest mechanism, verify that
claim and its cited boundary or decision. Findings changing what a plan holds
follow
[Changes to what a plan holds](../../../plan/.agents/references/plan-changes.md#changes-to-what-a-plan-holds).

Check ratings against cited evidence for one question: do they put the finding
in a raised cell of [What a round raises](round-protocol.md#what-a-round-raises)?
See [Vet verdicts](#vet-verdicts) for rating disagreements. A real cost choice
under [Real choices](round-protocol.md#real-choices) goes to the user; when that
section settles the choice, the verdict carries the winning option as the
correction.

## Vet verdicts

Return one verdict per finding number in the supplied schema (the runner writes
them in order with each original tier) and put reasoning in the explanation
field:

- **Accept**: keep the finding as written; may carry a note that the fix reads
  and the rebuttal need not answer.
- **Revise**: the fix should land something else (a change to correction, scope,
  evidence or tier that alters what lands). State the change in a few short
  sentences.
- **Drop**: state why the finding does not stand.
- **Needs user's ruling**: a real choice or supported decision change the vetter
  cannot settle.

A change leaving the landed result identical (clearer wording or an extra
source) is an `Accept` with a note, because `Revise` triggers panel split
detection under [Reconciliation](#reconciliation).

A reach, rarity or harm value read differently from the audit report is likewise
an `Accept` with a note (the audit report's values stand), with two exceptions
that change what lands:

1. The vetter's values put the finding in a "not raised" cell of
   [What a round raises](round-protocol.md#what-a-round-raises): verdict is
   `Drop`.
2. The vetter's rarity changes the correction under case 2 of
   [Real choices](round-protocol.md#real-choices): verdict is `Revise` with the
   winning option.

A contest or split on such a `Drop` keeps its judge under
[Reconciliation](#reconciliation) (ruler for C/D, user for A/B). The rebuttal
contests any revision that adds a correction for a not-raised harm. Vetters
never refer a rating to the user: ratings state facts, while
[Real choices](round-protocol.md#real-choices) sends only cost choices to the
user. Without the note rule, every rating disagreement across three tokens would
spawn splits or contests. Case:
[`rating-note`](../../../plan/CASES.md#rating-note).

## Rebuttal grounding

Read the audit report end to end, then every vet report. Follow
[Head drift](#head-drift) and note where moved files change an answer.

Carry accepts forward without re-reading or answering. For revisions, drops and
ruling items, read the underlying sources yourself (named file, covering test,
plan decision or boundary, episode commit bodies for unrecorded departures);
never trust audit or vet report quotes. Read `../plan/BOUNDARIES.md` and
`../plan/GROWTH-PATTERNS.md` when a verdict invokes them.

## Rebuttal answers

Answer every `Revise`, `Drop` and `Needs user's ruling` verdict of each vetter
in the supplied schema. Keep answers consistent across vetters on one finding.
When agreeing with a revised tier, name the new tier in the explanation so the
fix records it.

- **Agree**: keep the verdict. With a revision, carry the full revised
  correction so the fix has one text to apply. With a drop, omit explanation
  unless a note helps the fix. Agreeing with two vetters' revisions of one
  finding leaves the choice between them to the fix.
- **Contest**: state what the vetter misread, quote the evidence with file and
  line or plan section and state the right verdict. Contest only on evidence the
  vetter can read; a disagreement of taste is `Agree` with a note. Contest a
  referral settled by [Real choices](round-protocol.md#real-choices), naming the
  winner and cost evidence.
- **For user's ruling**: keep a real choice or plan-decision question open.
  State the audit report's position and evidence briefly and never settle it.

## Ruler duties

The ruler names the winner of each C or D contest or split from
[Reconciliation](#reconciliation). It runs after rebuttal and before fix, in a
read-only session that wrote no round reports, runs no writing commands and
applies nothing. It reads the audit, vet and rebuttal reports, follows
[Head drift](#head-drift) and works each finding in the
[Reading order](../skills/fix/references/ruling.md#reading-order) of
`ruling.md`, returning points, sources, winners and open choices in the supplied
schema:

1. **Open each named source verbatim.** Open every source with a tool call
   holding the exact name in the field: a file read by absolute path, or a
   command containing the path or six-character SHA. Runner-supplied whole files
   count as open. A relative or `cd`-relative read does not count; reread by
   absolute path.
2. **Use the winner words.** Name `report`, one or more vetter tags or `neither`
   with a one-line reason. Naming vetter tags means their verdicts were right.
3. **Respect [Real choices](round-protocol.md#real-choices).** When a real
   choice remains, do not choose: name the referring vetter or `neither` and
   state the choice in the open-choice field for the user before the fix (the
   winner stays the ruler's). Fixed-input changes stay premise errors for the
   user.

The runner verifies every named source by plain-text match against logged tool
calls and supplied whole files. It excludes the result-returning call because
that call repeats every source name. Relative paths fail because both repos can
share a relative path. One miss returns the ruler to open what it missed; a
second miss fails the round. Return the result under
[Runner result](round-protocol.md#runner-result). Without this check, a ruler
can rule from report quotes without opening sources. Case:
[`ruler-source-check`](../../../plan/CASES.md#ruler-source-check).

## Reconciliation

Build one outcome per finding from all vet verdicts, rebuttal answers and ruler
winners (`Accept` stands without rebuttal). Present agreed verdicts, contested
decisions and ruling items.

Every contest and split gets a non-party judge under one rule across all rounds:

1. A contest is the rebuttal contesting a vetter's verdict.
2. Two vetters split when their verdict words differ, or when both revise and
   the rebuttal does not agree with both. Two `Needs user's ruling` verdicts do
   not split, as both already send the finding to the user.
3. A contest or split is serious when the audit report or any vetter graded the
   finding A or B; the user names its winner.
4. The ruler names the winner of every C or D contest or split before the fix
   under [Ruler duties](#ruler-duties). The user then rules only on serious
   items.

Using the highest grade keeps one side from lowering a finding past the user.
Splits need a judge because rebuttals agree easily; contests need one because
the rebuttal and fix are parties. Two agreed revisions leave only the choice of
wording or fix, which the fix picks from evidence with its reason.

Before the fix starts, the runner asks the user every question the reviews leave, in one wait:

1. winners of serious contests or splits
2. choices on uncontested referrals or `For user's ruling` answers
3. choices on ruler entries with an open choice
4. on a merged round, choices where one report's review kept a fault and
   another's dropped it (or, on a file round, where surviving joined findings
   gave different plan answers). Only a user-named winner settles a
   keep-and-drop disagreement; a lane ruler's winner does not, and the user's
   choice decides the entry for the fix over that ruler winner.

The ruling chat reads reports and sources and recommends under
[Answering a ruling](../skills/fix/references/answer.md). A winner is `report`
(audit finding stands), one or more vetter tags (their verdicts apply) or
`neither` (no side was right, such as a third correction), with a one-line
reason stored on the finding. Non-panel tags are refused because a stored winner
must name a verdict on the finding. On a merged round, when the disputed
findings of one merged entry had different vet panels, the wait asks one winner
per disputed finding against its own panel (carrying its `source`) and stores
each answer on that finding alone while keeping any choice on the merged entry;
when every disputed finding of one merged entry had the same panel, the wait
asks one winner for the entry against that panel. A choice states what the fix
does in the user's words, credits no reviewer and is not stored (a stopped round
re-asks it). A winner may also carry a choice. Agreed revisions or drops ask
nothing, and an overturned referral reaches the user only via its judge.

On a merged round, the fix works from the merge report's merged list using its
merged entry numbers. The fix receives `contests` (each entry's `winner` and
`reason` from ruler or user, with `source` when a merged entry carries
per-finding winners and omitting any lane ruler's winner superseded by a user
winner or keep-and-drop choice) and `choices` (in the user's words) from its
first call. Apply every winner (vetter tags apply those verdicts) and choice
without re-deciding, never pick a side in a contest or split and never re-argue
an agreed verdict. Every fix invocation is commit-blocked while any supplied
contest lacks a winner, and reporting finished with an open contest fails the
round.

When every verdict is `Accept` with no rebuttal, present findings as agreed by
auditor and panel. The user rules by exception: a go accepts the outcome, and a
reservation reopens the named item (ground it before answering).

A real cost choice needs its own answer even when the round is accepted. Apply
[Real choices](round-protocol.md#real-choices) first; settled choices present as
decided. Picking the simpler mechanism makes it the correction; changing a plan
reason becomes a cross-repo finding; keeping the machinery records the ruling
and reason. Record rulings once under
[Recording a ruling](../../../plan/.agents/references/plan-changes.md#recording-a-ruling):

1. When the plan repo is judged, this fix records the ruling with the change.
2. When deferred, the finding names the round and finding or open item so the
   planning fix can read the reports and round file.

Open cross-repo findings go to the user here: carry the answer and reason in the
deferral, or leave it open if the user does not rule. Never choose for them.

Settled corrections are authorised by
[Round completion](../../../plan/.agents/references/planning-rules.md#round-completion)
(planning) or the fix invocation (implementation). The fix stops for a ruling
only on decisions the runner did not ask before it:

- a real choice raised by repo changes, a rebuttal note or an open cross-repo
  finding
- a drift correction that changes a finding

When nothing is open, state one outcome per finding and apply it. An undirected
cross-repo choice outside the judged repos stays open in the deferral and does
not block applying settled findings.
