---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/implementation-protocol.md
  - commit-scope.md
  - ../../../../../plan/GROWTH-PATTERNS.md
  - ../../../../../plan/BOUNDARIES.md
  - ../../../../tools/audit-round/src/listed-files.json
---

# Implementation audit workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

[round-protocol.md](../../../references/round-protocol.md) owns evidence, tiers,
ratings and runner results;
[implementation-protocol.md](../../../references/implementation-protocol.md)
owns deviations, settlement and shared implementation forms;
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
target resolution and argument order. Count the step scope against the plan's
**Implementation plan** numbering.

When the invocation names commit references (including `HEAD` or `HEAD-<n>`)
instead of a plan, use `commit-scope.md` beside this file for scope, gate,
baseline, coverage, report, record and settlement, and follow the rest of this
workflow unchanged.

This workflow also covers implementation audits of plan-repo changes. Follow
every judged repo's `CLAUDE.md` and use **Finding metadata** for all findings.
An audit with findings ends at its audit report; one with none follows
[Clean completion](#clean-completion).

## Ready gate

Before auditing, scan `../plan` with `git log --oneline` filtered to `<stem>/`.
The gate passes if a `<stem>/ready` marker exists (valid until loop-close). If
not, name the newest stem commit, state that the plan is not ready and stop;
continue only on the user's explicit word.

## Round strategy

Follow the supplied resolved step range exactly (under
[Plan targets](../../../../tools/audit-round/CLAUDE.md#plan-targets)); never
select, propose or replace it. The runner supplies judged repos and heads from
the selected steps.

For a plan-scoped audit, a trailing open-deferrals object adds Repo Edu to the
repo set for those named corrections without changing the step range.

## Round

Run one read-only round judging only the repo set. Report in order under
[Audit report file](#audit-report-file) and finish clean under
[Clean completion](#clean-completion), or stop with findings. Apply **Finding
metadata** for every finding's location and rating tokens, including deferrals.

## Evidence

Assess the implementation and draft findings against the supplied growth
patterns.

In each judged repo, find the in-scope step commits by joined topic stems plus
later corrections and touched-file history (including off-plan fixes) to judge
current behaviour and recorded departures. Read both repos for a both-repo
round. This discovers scope evidence only; do not compute a watch episode or
trajectory.

Read the plan end to end and current files implementing every in-scope step in
every judged repo (including files added or moved later).

Check the supplied boundaries beside the plan (boundaries can be newer than the
plan). This is a check, never a source of findings, never a minimum to raise and
never edited:

1. Shipped code crossing a current boundary lands as a finding.
2. A plan step conflicting with a current boundary lands as a cross-repo finding
   under [Cross-repo findings](#cross-repo-findings).
3. Proposed corrections and deviation rulings may not cross a boundary.

This round is read-only and runs no checks or tests. Read each affected
package's `CLAUDE.md` and `package.json` (and plan `CLAUDE.md` for plan-repo
changes) without running scripts.

## Coverage

Before drafting findings, build a coverage table from **Implementation plan**
with one row per in-scope step: implementing commits or code, and disposition
(`implemented`, `deviated`, `incomplete` or `dropped`). Step 1 through the last
listed step is whole-plan and expects an `implemented` marker newer than the
latest hosted step in every hosting repo (apply the settlement rule if missing
or stale). Unreached steps stay `incomplete`, not findings. Inspect the full
in-range implementation and every binding **Decisions** entry without adding
decision rows; violations are findings.

Close the table with:

`Implementation coverage: I/T implemented; V deviated; N incomplete; R dropped.`

Include this table and counts in a clean audit report before stating there are
no findings.

## Listed files

Compare files changed by in-scope steps in each judged repo against the supplied
`listed-files.json`. Apply the implementation-audit duties of
[Doctrine changes](../../../../../plan/.agents/references/planning-rules.md#doctrine-changes)
(the failure-record check, the finding for a plan without one and the call on a correction that goes
beyond that check). When any step changed a listed file, read `../plan/FAILURES.md` whole and state
so in the audit report opening, citing that section and the failure record.

Commit-scoped rounds skip this comparison (no plan covers them); see
`commit-scope.md` **Record** for where listed-file findings go.

## Findings

Grade findings with
[implementation tiers](../../../references/round-protocol.md#implementation-tiers)
and **Finding metadata**. When a finding's root cause is the plan itself, say so
and carry the plan correction under [Cross-repo findings](#cross-repo-findings).

## Cross-repo findings

Use
[Shared implementation forms](../../../references/implementation-protocol.md#shared-implementation-forms)
for directed fixes, deferrals and closing citations, and **Finding metadata**
for location tokens. State the correction, code evidence and any user ruling
with its reason.

Classify each plan-bound cross-repo finding (**Finding metadata** decides
whether it defers):

- **Stale text**: under
  [Finding metadata](../../../references/round-protocol.md#finding-metadata).
- **No choice needed**: one substantive plan correction stands. Changes to a
  decision's meaning or reason carry the comparison in
  [Changes to what a plan holds](../../../../../plan/.agents/references/plan-changes.md#changes-to-what-a-plan-holds),
  which decides settlement. A missing rule or row is new work shown for the user
  to accept or revise.
- **Choice needed**: several sensible corrections exist. List the options in the
  audit report so the fix puts them to the user and carries the answer and
  reason in the deferral (or leaves it open), never choosing for them.

Before proposing a **Decisions** change, read the archived source the plan came
from when present (absence is normal), so the user does not choose against an
uncarried reason.

Every deferral traces to files inspected in this round or a user choice made in
this round's fix. Judge every supplied Repo Edu deferral against current code: a
missing correction becomes a finding naming the deferring full commit ID and
position; an already-present correction adds no finding and writes one opening
line `Satisfied deferral: <full-sha>/<position> <title>.`. Account for every
supplied item via a satisfied-deferral line or a finding; every completed route
cites every supplied deferral.

## Episode settlement

Follow
[Implementation settlement](../../../references/implementation-protocol.md#implementation-settlement).

## Audit report order

Follow [Audit reports](../../../references/round-protocol.md#audit-reports).
Supply the plan, ready commit, implementation commits and resolved range from
this audit's evidence, and deliver under [Audit report file](#audit-report-file).

## Audit report file

Follow [Audit reports](../../../references/round-protocol.md#audit-reports) and
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing).

## Clean completion

Follow
[Direct clean completion](../../../references/round-protocol.md#direct-clean-completion).
