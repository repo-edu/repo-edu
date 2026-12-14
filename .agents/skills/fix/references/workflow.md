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

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

This phase starts from an implementation-audit report (or a merge report and
every non-empty audit report on a merged round) with its vet, rebuttal and ruler
reports, applies accepted fixes, winners and choices and lands the round's
records. Zero-finding audits use **Direct clean completion**.

[round-protocol.md](../../../references/round-protocol.md) owns ratings and runner results;
[round-review.md](../../../references/round-review.md) owns reconciliation (including supplied
`contests` and `choices`, and the rule that blocks every commit while a supplied contest lacks a
winner);
[implementation-protocol.md](../../../references/implementation-protocol.md)
owns record meaning; [round-grammar.md](../../../references/round-grammar.md)
owns commit record bullets;
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
paths and arguments. Follow **Reconciliation** after grounding, follow the
`CLAUDE.md` of every touched repo and return via
[Runner result](../../../references/round-protocol.md#runner-result) with
`closingNote` and `settling: null`.

For a file target, follow
[file-audit.md#fix](../../audit/references/file-audit.md#fix). A file target has
no plan and no deferrals. Apply only the findings that need no plan, never
change a listed file and stop for a ruling if a finding needs a plan after all.
Commit applied fixes in the `file-audit` form and land no commit when no finding is applied.

## Audit report discovery

Use supplied paths unchanged
([Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing)) and
read judged repos and audited heads from the audit report opening.

## Grounding

Read the audit report (or the merge report and every non-empty audit report) and
available vet, rebuttal and ruler reports end to end. On a merged round, work
from the merge report's merged list and cite merged entry numbers in commit
record bullets. Read the plan in `../plan` for in-scope steps and cited
**Decisions** (for an archived plan, read sibling `README.md` first).

Follow [Head drift](../../../references/round-review.md#head-drift): drop any
finding already resolved by a later commit and name that commit. Continuing a
stopped round, read commits already landed by the round and uncommitted edits in
touched files before applying the rest.

For every remaining finding, verify what you are about to change by reading
named files at `HEAD`, covering tests (if code) and each touched package's
`CLAUDE.md`. If a decision encountered in the fix's own work stays open
(including a ruling required by `CLAUDE.md`), follow
[Writing a ruling](ruling.md) at the supplied path; for blocked work, follow
[Runner result](../../../references/round-protocol.md#runner-result).

## Applying corrections

Apply every settled correction under **Reconciliation** and **Shared
implementation forms**. Every fix is a root-cause fix under repo `CLAUDE.md` and
home complexity escalation; apply structural changes in full rather than
narrowing them.

When phase arguments end with an open-deferral object, verify the audit report
accounts for every item (via `Satisfied deferral:` or a finding) and settle
every item in the records under **Shared implementation forms** and
[commit record bullets](../../../references/round-grammar.md#commit-record-bullet).
A changed destination uses a graded bullet with the item's citation. A satisfied
or dropped item uses an untiered citation. For a Repo Edu deferral without Repo
Edu file changes, put that citation in whichever judged repo already gets the
record and never create a citation-only Repo Edu record. Plan deferrals close
only from plan commits. Direct clean completion adds untiered citations when no
fix runs.

Format only fixed files and typecheck. A docs-only fix runs no tests. For each workspace package
whose source changed, run `pnpm test <package path>` once if either condition holds for that
package:

1. The fix cannot name the test files that cover the changed behaviour.
2. The fix changes a file under a `__tests__` folder that is not itself a test file, because other
   test files read it. Case: [`fix-helper-suite`](../../../../../plan/CASES.md#fix-helper-suite).

Otherwise, run the test files that cover the changed behaviour for that package. Any failing test
blocks the record. A failure the fix believes unrelated becomes a finding in its own right. Run
validation tools only when the fix concerns their rule, and plan-repo Markdown formatting only on
changed files (replacing the root `pnpm fix`/`pnpm check`/`pnpm test` default). Run writing commands
only when no other fix is running in either directed tree.

Proof requiring a CI run (such as a live-provider job on `main`) is never
required work here: CI needs pushed commits, pushing is the user's and the next
audit reads the run. Apply the code, land the record, note the owed run in the
handoff and finish.

## Records

Land records under
[Shared implementation forms](../../../references/implementation-protocol.md#shared-implementation-forms),
[Finding metadata](../../../references/round-protocol.md#finding-metadata) and
[commit record bullets](../../../references/round-grammar.md#commit-record-bullet)
(including a clean record after reconciliation). Commit rounds use the
commit-audit form under
[commit-scope.md#record](../../audit/references/commit-scope.md#record) and
never apply listed-file findings (name them in the handoff for a chat or plan).
File rounds follow [file-audit.md#fix](../../audit/references/file-audit.md#fix).

The invocation grants round record commits, directed plan-repo fixes and
admitted stale-text plan-repo fixes once checks pass. Anything outside the
landed round's file set still asks.

## Completion

After corrections, checks and records finish, follow
[Handoff](../../../references/round-protocol.md#handoff) and **Runner result**.
Leave round reports where they are.

## Closing the episode

Follow
[Implementation settlement](../../../references/implementation-protocol.md#implementation-settlement).
