# Implementation round protocol

This reference owns implementation-only rules shared across Repo Edu and the
plan repo: judging deviations, implementation settlement and shared
implementation forms. Core rules live in [round-protocol.md](round-protocol.md);
review and reconciliation live in [round-review.md](round-review.md). Plan-repo
workflows reach this file at
`../repo-edu/.agents/references/implementation-protocol.md`.

## Judging deviations

Judge shipped code first for correctness and repository quality, not strict
plan conformance. A departure fixing a real plan error is right: record it as
`deviated` in the coverage table, not as a finding.

A missing departure reason is a finding only when it leaves a live instruction
misleading or an important constraint unexplained. State that maintenance
problem and repair its live owner without rewriting old commits; read targeted
history when intent matters. Code faithfully following a defective plan into a
defect is still a finding. Never reopen settled decisions on taste; require
correctness or quality evidence.

## Implementation settlement

A round is whole-plan when its range runs from step 1 through the plan's last
step (adding a step makes earlier whole-plan rounds partial). Settlement is
whole-plan rounds on finished code stabilised at C or below with no new A, with
every coverage row classified. A clean round is not required; prior audit
commits guide re-verification without excusing inspection.

The watch judges convergence and structural growth; the user owns settlement.
Final whole-plan rounds expect an `implemented` marker in every repo hosting a
listed step, newer than its newest hosted step; if missing or stale, name it
once and continue on the user's word without blocking later rounds.

Loop-close asks before archiving unless either repo holds a whole-plan
implementation-audit record newer than the plan's latest step commit, because
close is the last point to notice a missing audit. It runs through the
[loop-close workflow](../../../plan/.agents/skills/close/references/workflow.md)
and writes each repo's closing form under
[Shared implementation forms](#shared-implementation-forms), with no compiled
history because stem scans already show every round. Commit-scoped rounds use
their own settlement rule.

## Shared implementation forms

This section owns `<stem>/` forms for plan-related implementation work in both
repos. A stem is the current plan filename without `.md` or `-widen`. See
[subject-grammar.md](subject-grammar.md) for subject shapes, Repo Edu's
[Commit Capability Tag](../../CLAUDE.md#commit-capability-tag) and
[Commit Model Record](../../CLAUDE.md#commit-model-record) for attribution and
[Round files](../../tools/audit-round/CLAUDE.md#round-files) for report
filenames (which need not match subject scope spelling).

A step commit carries no severity sequence because it lands planned work as
designed; grading it would only restate plan rounds or kind and show as a
repeating maximum in the trajectory.

File-changing roles:

- `impl-<n>`: one plan step per commit, with conventional kind and no severity
  sequence. Its opening model record gives reported model, launched effort and
  active implementation time (split at the first commit when hosted in both
  repos so work is counted once).
- `impl-audit-<step scope>` with severity sequence and conventional kind: an
  implementation-audit fix (read by the watch as trajectory evidence).

Empty records and markers (no conventional kind):

- `impl-audit-<step scope>` with severity sequence and no kind: records a round
  whose accepted findings are all deferrals to the other repo, changing no file
  in its own repo.
- `impl-audit-<step scope>` with `clean`: records a clean round once, in the
  sole judged repo or in Repo Edu when both were judged (see the audit report's
  opening). A repo without findings gets no record when another repo had
  findings; peer trajectories read it through judged-repo walks. Declined rounds
  land no commit because disagreement is not a state. Clean commit audits
  (`commit-audit` with `clean`) use the same single-placement rule.
- `implemented`: records that every step this repo hosts has landed (one marker
  per hosting repo). Granted by the implementation request; written by the
  runner after Git proves hosted shares landed and verification passes, using
  the assigned coder's resolved release and effort. Must be newer than the
  repo's latest hosted step. Uncommitted changes never block it because step
  commits alone prove landing. Empty commit with no concurrent work.
- `closed`: records settled implementation-audit rounds on the user's word.

An extra empty record would read as false convergence evidence for files the
round did not re-test.

Plan identity, role, auditor, step numbers and scope live only in the subject
(no `Plan:`, `Step:` or `Audit:` body lines). Use a stem prefix only for steps,
implementation audits and markers; off-plan rework uses an ordinary conventional
subject and enters the watch through touched files.

Records are keyed to the repo whose files change, never to plan kind: a
both-repo step lands one commit per repo, audit fixes and deferral records land
only in repos with accepted findings and clean rounds follow the placement rule
above. Step scope sets the initial judged repos; open Repo Edu deferrals add
Repo Edu for those corrections without changing the step range.
[Report lifecycle](../../tools/audit-round/CLAUDE.md#report-lifecycle) never
changes record keying, and either round may read the other repo as evidence.

Undirected findings outside the judged repo set defer in the round's commit body
(direction-free). A later round closes a deferral by citing its full commit ID
and position in the
[commit record bullet](round-grammar.md#commit-record-bullet) form (exact match
prevents colliding short IDs). Graded destination bullets carry one citation per
applied deferral. If a Repo Edu deferral is satisfied or dropped without a Repo
Edu file change, place the untiered citation in whichever judged repo already
gets the record (no citation-only Repo Edu record); the open-deferral reader
checks both Repo Edu history and plan stem commits for Repo Edu citations. Plan
deferrals close only from plan commits. Citations make openness a Git fact
rather than a text comparison. Case:
[`deferral-citation`](../../../plan/CASES.md#deferral-citation).

User-directed fixes (including plan-file fixes) and stale-text plan corrections
under [Finding metadata](round-protocol.md#finding-metadata) land as their own
plan-repo commits in round form (with section location for stale text). Cite the
finding applied without duplicating it as a deferral or implementation record;
add `applies` only when also closing an earlier deferral.

Writes in one repo never trigger or wait on the other, with two undirected
exceptions: stale-text plan corrections above, and automatic implementation
series chaining one scoped planning round before the series decision when a
plan-repo deferral is open (a failed or unfinished chained round leaves the
deferral open). Plan files, rounds and `ready` stay in the plan repo. The plan
repo's loop-close move is its single `<stem>/closed` commit.
