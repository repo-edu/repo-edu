---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/round-review.md
  - ../../../references/implementation-protocol.md
  - ../../../../../plan/BOUNDARIES.md
  - ../../../../../plan/GROWTH-PATTERNS.md
---

# Implementation-vet rebuttal workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

Answer every panel vetter's non-accept verdicts on behalf of the audit report in
one rebuttal report. The runner starts a fresh session on the auditor's model
and effort ([Commit Capability Tag](../../../../CLAUDE.md#commit-capability-tag),
[Round files](../../../../tools/audit-round/CLAUDE.md#round-files)). Ground
answers under **Rebuttal grounding**. This phase is read-only, runs no writing
commands and lands nothing. Follow **Runner result** for every ending.

## Audit report discovery

Follow [Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing)
for path resolution and argument order. Read judged repos and heads from the
audit report opening.

## Rebuttal file

Follow **Rebuttal answers** and return answers in the supplied schema.

Your answers decide whether two vetters' revisions of one finding split under
**Reconciliation**: agreeing with both leaves the choice to the fix; contesting
or referring either creates a split. Every contest and split goes to its judge
(the user for A or B, the ruler for C or D).

Then stop: the ruler and fix consume the reports under
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing).
Planning rebuttals use their route's completion rule.
