# Implementation round protocol

This reference owns implementation-only rules shared across implementation
rounds in Repo Edu and the sibling plan repo: judging deviations,
implementation settlement and shared implementation forms. The
[shared round protocol](round-protocol.md) owns core finding tiers, severity
sequences, finding metadata, handoffs and runner results. The
[round review protocol](round-review.md) owns head drift, vet, rebuttal, ruler
and reconciliation. Read this file from the Repo Edu checkout; plan-repo
workflows reach it at
`../repo-edu/.agents/references/implementation-protocol.md`.

## Judging deviations

An implementation audit is not a strict conformance audit. Judge the shipped
code first. It must be correct and meet the repository's quality standards. A
departure that responds to a real plan error is correct behaviour. Record it
as deviated in the coverage table, not as a finding, when the code is right.

A missing departure reason is a finding only when it leaves a live instruction
misleading or an important constraint unexplained. State that concrete
maintenance problem and repair its live owner without rewriting old commits.
Read targeted history when intent matters. Code that faithfully followed a
defective plan into a defect is still a finding. Do not reopen a settled
decision on taste; require correctness or quality evidence.

## Implementation settlement

An implementation round is whole-plan when its range starts at step 1 and ends
at the current implementation plan's last step. A plan that gains a step makes
an earlier whole-plan round partial. Settlement is whole-plan rounds on the
finished code whose severity has stabilised at C or below with no new A, each
coverage table classifying every row. A clean round is not required. Prior
audit commits inform those rounds and name fixes to re-verify but never excuse
a row from inspection.

The watch judges convergence and repeated structural growth; the user owns
settlement. The final whole-plan round expects an `implemented` marker in every
repo that hosts a listed step, newer than that repo's newest hosted step. When a
marker is missing or stale, name it once and continue on the user's word. Later
rounds do not wait for it.

Loop-close asks before archiving unless either repo holds a whole-plan
implementation-audit record newer than the plan's latest step commit. It
continues only on the user's answer when that record is absent, because close
is the last point where a missing audit can still be noticed.

Loop-close follows on the user's word through the
[loop-close workflow](../../../plan/.agents/skills/close/references/workflow.md).
That workflow writes each repo's closing form under
[Shared implementation forms](#shared-implementation-forms). Stem
scans already show every round, so no compiled history belongs in a closing
body. Commit-scoped rounds use their own series settlement rule.

## Shared implementation forms

This section owns what the `<stem>/` forms used for plan-related implementation
work record in both repos. A stem is the current plan filename without `.md` and
without any `-widen` postfix. The [subject grammar](subject-grammar.md) owns
the shape of every implementation subject: role spellings, scope forms and slot
order. Repo Edu's
[Commit Capability Tag](../../CLAUDE.md#commit-capability-tag) and
[Commit Model Record](../../CLAUDE.md#commit-model-record) own attribution. The
runner's [Round files](../../tools/audit-round/CLAUDE.md#round-files) rules own
audit report filenames; a subject scope and an audit report filename need not
have the same spelling.

A step commit has no severity segment. A severity sequence measures a round:
the graded findings an audit surfaced. A step lands planned work as designed,
so a grade on it can only restate the plan rounds that decided the work or the
kind in its postfix, and a run of steps at the plan's tier would read in the
trajectory as the same maximum repeating.

Two roles change files. `impl-<n>` lands one plan step, always a single step per
commit, and carries a conventional kind and no severity sequence. Its opening
model record names the reported model, launched effort and active
implementation time. A step hosted in both repos splits that time at its first
commit, so its two records do not count work twice.
`impl-audit-<step scope>` with a severity sequence and a conventional kind lands
an implementation-audit fix. The subject grammar requires the conventional kind
on fix commits. The watch workflow owns how it reads these records as trajectory
evidence.

Empty records and markers carry no conventional kind:

- `impl-audit-<step scope>` with a severity sequence and no kind records an
  implementation-audit round that accepts only findings deferred to the other
  repo and changes no file in its own repo. Its body carries those deferrals
  until a later destination-repo round cites and applies them.
- `impl-audit-<step scope>` with `clean` in the sequence's place records a clean
  implementation-audit round. It lands once per round, in the sole judged repo
  or in Repo Edu when both repos were judged. The audit report's opening
  identifies the judged repo set.
  A repo whose files took no finding gets no record from a round that found
  some elsewhere, so a both-repo round with findings in one repo lands one
  record, and the peer repo's trajectory reads that record through the judged
  repos' walks. A declined round lands no commit because disagreement is not a
  state. A clean commit audit's record, its series label and `commit-audit`
  role with `clean`, lands by the same rule, so one rule places every clean
  record.
- `implemented` records that every implementation step its repo hosts has
  landed; its subject names that share, and a plan with steps in both repos
  carries one marker per repo. The implementation request authorises the
  marker without further approval. The runner writes it after Git proves every
  hosted share landed and required verification passes. It uses the assigned
  coder's resolved release and effort for the marker's capability tag and
  model record. The current marker must be newer than that
  repo's latest hosted step; a later hosted step makes an older marker stale.
  Working-tree and index changes never block the marker, including changes to
  files a hosted step touched, because the hosted step commits alone determine
  whether implementation landed. The marker is an empty commit and includes no
  concurrent work.
- `closed` records that its repo's implementation-audit rounds have settled. It
  is that repo's closing commit and is written on the user's word.

An extra empty record would read as convergence evidence for files the round
did not re-test.

Plan identity, role, auditor, step numbers and step scope live only in the
subject. No `Plan:`, manual `Step:` or `Audit:` body lines repeat them. A
plan-related commit carries a stem prefix only when it is a step, an
implementation-audit round or a marker. Off-plan rework keeps the repo's
ordinary conventional subject and enters the watch through the files it touches.

Implementation records are keyed to the repo that hosts their changed files,
never to a plan kind. A step commit lands in the repo whose files it changes; a
step changing files in both repos lands one independent commit in each. An
implementation-audit round's records follow the same keying: its fix commits and
deferral records land only in repos whose files took accepted findings; a
clean round follows the single-placement rule above. The implementation audit
workflow derives the initial judged repo set from the user's step scope. Open
deferrals into Repo Edu add that repo to the set for their named corrections,
without changing the selected step range. Report placement under the runner's
[Report lifecycle](../../tools/audit-round/CLAUDE.md#report-lifecycle)
never changes record keying. Each round may read the other repo as evidence. A
round defers a finding whose fix falls outside its repo set in its own commit
body until a later round cites and applies it. The rule is
direction-free and deferral covers only work nobody directed. A later round
record that applies a deferral cites it by the deferring commit's full commit
ID and the deferral's position, in the round grammar's
[commit record bullet](round-grammar.md#commit-record-bullet) form. The reader
compares both exactly, so one citation cannot close two deferrals whose short
forms and positions match. A graded bullet in the destination repo carries one
citation per deferral its change applies. When a
deferral into Repo Edu is satisfied or dropped without a Repo Edu file change,
the untiered citation bullet sits in whichever judged repo already gets the
round record. No extra Repo Edu record lands for the citation. Deferrals into
the plan repo still close only from plan commits. The open-deferral reader
accepts Repo Edu-bound citations from Repo Edu history and the plan's stem
commits. The citation makes openness a Git fact instead of a judgement from
comparing the deferral with the destination text.
Case: [`deferral-citation`](../../../plan/CASES.md#deferral-citation).

The user may direct such a fix into the running round instead, a plan-file fix
included; a directed plan-file fix lands as its own plan-repo commit in the
round form. A stale-text correction under [Finding metadata](round-protocol.md#finding-metadata)
lands as its own plan-repo commit in the round form with the finding's section
location. Each plan-file commit cites the finding it applies; do not also record
that finding as a deferral or an implementation record. A stale-text fix carries
an `applies` citation only when it also applies an earlier deferral.

No write in one repo otherwise triggers or waits on a write in the other. Two
undirected exceptions apply. An implementation-audit fix lands the stale-text
correction above in the plan repo. An automatic implementation series chains one
scoped planning round before its series decision when a deferral into the plan
repo is open. Each round still lands its own record, and a failed or unfinished
planning round leaves the deferral open. Plan records, the plan file, its rounds
and `ready`, stay in the plan repo for every plan. The plan repo's loop-close
move is its one `<stem>/closed` commit, so no second closing marker is written
there.
