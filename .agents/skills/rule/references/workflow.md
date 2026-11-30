---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/round-review.md
  - ../../../references/implementation-protocol.md
  - ../../fix/references/ruling.md
  - ../../../../../plan/BOUNDARIES.md
  - ../../../../../plan/GROWTH-PATTERNS.md
---

# Implementation ruler workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

Name the winner of each C or D contest or split of an implementation audit under
**Reconciliation**, from the audit, vet and rebuttal reports. Follow **Ruler
duties** (including read-only limits), work each finding in the **Reading
order** of `ruling.md` and return results in the supplied schema under **Runner
result**.

## Inputs

Follow [Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing)
for paths and argument order. Read judged repos and heads from the audit report
opening and judge the supplied findings.

## Judging

Apply the standards of **Finding explanations**, **Real choices**, **Judging
deviations**, **Vet checks** and (for reopening a plan decision)
[Changes to what a plan holds](../../../../../plan/.agents/references/plan-changes.md#changes-to-what-a-plan-holds).
Read the in-scope plan steps, every cited **Decisions** entry and the code and
covering test at current `HEAD`, by absolute path.

Then stop: the fix applies the winners under
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing).
