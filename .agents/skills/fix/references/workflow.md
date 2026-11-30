---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/round-review.md
  - ../../../references/implementation-protocol.md
  - ../../../references/round-grammar.md
  - ../../../references/subject-grammar.md
  - ruling.md
---

# Implementation fix workflow

The header's files are part of this workflow. Paths are relative to this file.
The runner supplies them whole. Read each file once. Apply the `simple`
requirement to the whole session and skip its confirm-and-wait step.

This workflow is the fix phase of an implementation-audit round. The audit is read-only and ends at
its audit report. An audit with findings stops there. This workflow starts from that audit report:
it reads the audit report, its vet reports, its rebuttal report and any ruler report, applies the
accepted corrections, the winners and the user's choices, and lands the round's records.

An audit with no findings
uses the shared protocol's **Direct clean completion**.

The [shared round protocol](../../../references/round-protocol.md) owns rating meanings and runner
result meaning. The [round review protocol](../../../references/round-review.md) owns
reconciliation, and the [implementation protocol](../../../references/implementation-protocol.md)
owns record meaning. The
[round grammar](../../../references/round-grammar.md) owns the commit record
bullets. The runner writes the reports from the phase results and owns paths under
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing).
Follow **Reconciliation** after grounding the findings below.

The runner asks the user every question the reviews leave before this fix starts, under
**Reconciliation**. When the phase arguments include a `contests` object, its entries are the
round's contests and splits, each with the `winner` and `reason` the ruler or the user named. A
`choices` object carries the user's choice on a finding, in the user's words. Apply every winner and
choice without deciding it again, and never pick a side in a contest or split yourself. A winner
that names vetter tags applies those vetters' verdicts. Every fix invocation is commit-blocked while
any supplied contest lacks a winner, and a fix that reports finished with an open contest fails the
round.

Follow the shared [Runner result](../../../references/round-protocol.md#runner-result) for every
ending. Put the closing note in `closingNote` and use `null` for `settling`.

Follow the `CLAUDE.md` of every repo a fix touches.

## Audit report discovery

Use the supplied paths unchanged. The runner's
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns the
arguments. Read the judged repos and audited heads in the audit report's opening.

## Grounding

Read the audit report end to end, then its supplied vet, rebuttal and ruler
reports when they exist. Read the plan in `../plan` for the steps the audit report's scope names
and for every **Decisions** entry a finding cites. When the plan is archived, read the
`README.md` beside it first.

Follow [Head drift](../../../references/round-review.md#head-drift). When the
moved tree already resolved the defect, drop the finding and name the
resolving commit in the presentation. A fix that continues a stopped round reads the commits the
round already landed and any uncommitted change in a file its corrections touch before it applies
the rest.

For every finding that stays, read the files it names at HEAD, the test that
covers them when it is code, and the `CLAUDE.md` of each package a fix would
touch. The audit report's evidence is the round's; this session verifies what it
is about to change.

When a decision the fix meets in its own work stays open, follow
[Writing a ruling](ruling.md) at the supplied ruling path, including when a
repo's `CLAUDE.md` requires a ruling before a correction.
For blocked work, follow the shared
[Runner result](../../../references/round-protocol.md#runner-result).

## Applying corrections

Apply every correction settled under the round review protocol's **Reconciliation** rule.
Use the implementation protocol's **Shared implementation forms** for directed fixes
and deferrals. Every fix is a
root-cause fix under the repo's `CLAUDE.md` and the home policy's complexity
escalation rule. A correction those rules turn into a
structural change is applied as that structural change, never narrowed to
fit.

When the phase arguments end with an open-deferral object, settle every item in
the round's records. Check that the audit report accounts for every object item
through either a `Satisfied deferral:` line in its opening or a finding. A
changed destination uses a graded bullet with the item's
citation in the round grammar's
[commit record bullet](../../../references/round-grammar.md#commit-record-bullet)
form. A satisfied item, or an item the review
drops, uses the untiered citation. Direct clean completion adds the untiered
citations itself when no fix runs. When a deferral into Repo Edu is satisfied
or dropped without a Repo Edu file change, put that citation in whichever
judged repo already receives the round record. Do not create a citation-only
Repo Edu record. Deferrals into the plan repo still close only from plan
commits.

Then format only the fixed files, and typecheck and run
`pnpm test <package path>` for each workspace package whose source a fix
changed. A fix that changes only documents runs no suite. A failing test in
such a package blocks the record. A failure the fix believes unrelated becomes
a finding in its own right and is never left out of the round's scope. Run a
validation tool only when the fix concerns the rule it enforces, and the
plan repo's Markdown format only on the files a fix changed. This replaces
the root verification default of `pnpm fix`, `pnpm check` and `pnpm test`
with the same checks on the packages a fix touched.
Run writing commands only while no other fix is running in either directed
working tree.

A correction may ask for a proof only a CI run can give, such as a passing
live-provider job on `main`. That proof is never required work of this phase:
CI runs only on pushed commits, pushing is the user's, and the next audit reads
the run as evidence. Apply the code part, land the record and name the owed run
in the handoff. The phase finishes; it does not fail over a run that cannot
exist yet.

## Records

Land records under the implementation protocol's
[Shared implementation forms](../../../references/implementation-protocol.md#shared-implementation-forms),
which owns placement and its reasons. Use the shared protocol's
[Finding metadata](../../../references/round-protocol.md#finding-metadata) and
the [record bullet grammar](../../../references/round-grammar.md#commit-record-bullet)
for their contents, including a clean record reached through reconciliation. A
commit round's records take the commit-audit form in either repo, under the
commit scope's [Record](../../audit/references/commit-scope.md#record). Its fix
does not apply a finding whose correction changes a listed file; it names that
finding in its handoff as work for a chat or for a plan, under the same
section.

The invocation grants the round's record commits, any directed plan-repo
correction commit and any stale-text plan-repo correction admitted by the
implementation audit once the checks above pass. Anything outside the landed
round's file set still asks.

## Completion

After all required corrections, checks and records are complete, follow the
shared protocol's [Handoff](../../../references/round-protocol.md#handoff), then the
shared protocol's **Runner result**. The round's reports stay where they are.

## Closing the episode

Follow the implementation protocol's
[Implementation settlement](../../../references/implementation-protocol.md#implementation-settlement).
