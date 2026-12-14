---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - round-merge.md
  - file-audit.md
---

# File-audit merge workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

You are merging the reviewed audit reports of one standing source file into a
single numbered list of faults. Follow [round-merge.md](round-merge.md) for the
shared read-only, grouping, merged-entry and boundary rules, with the
file-audit rules below.

[file-audit.md](file-audit.md) owns
[whether a finding needs a plan](file-audit.md#whether-a-finding-needs-a-plan)
and the three seed fields; do not repeat or reapply either rule here.
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
argument order.

## Read first

1. Every supplied audit report with its vet reports and any rebuttal report.
2. Any stored seeds the audits received, as read-only context.
3. The audited source file and every `file:line` place the findings name, so
   every grouping rests on the code and not on report summaries alone.

## File-audit merge rules

1. **Grouping places.** In each multi-finding group's reason under
   [round-merge.md](round-merge.md#grouping), name the `file:line` places each
   joined finding gives and state what you read in the code and what you
   inferred.
2. **Correction or seed fields.** Take the entry's wording and its correction or
   seed fields from one joined report's finding, as that report's review left
   them, choosing from surviving findings when any survived. Write no new
   finding, no new correction and no seed fields of your own.
3. **Two plan answers.** When a group's surviving findings gave different plan
   answers, take the correction of a surviving finding that needs no plan, as
   its review left it. When every joined finding was dropped and they gave
   different plan answers, take a dropped finding that needs no plan. Leave
   choosing between fixing and storing a seed to the user. If the user stores it
   as a seed, the fix writes the seed fields under
   [file-audit.md#fix](file-audit.md#fix).

## File-audit boundaries

1. A file round runs no ruler: every contest, split or referral goes to the user
   even when this session shares a model with an auditor.
2. Never ask again whether a finding needs a plan and never change any report's
   plan answer.
3. The runner derives every question for the ruling wait from your groups and
   from each joined finding's stored reviews and plan answer.

Return the completed merge in the supplied schema under
[Runner result](../../../references/round-protocol.md#runner-result).
