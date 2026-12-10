---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - file-audit.md
---

# File-audit merge workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

You are merging the reviewed audit reports of one standing source file into a
single numbered list of faults. This is a read-only phase: change no file, write
no report file yourself, run no command that writes, commit nothing and start no
dev server, build or test run.

[round-protocol.md](../../../references/round-protocol.md) owns implementation
tiers and runner results. [file-audit.md](file-audit.md) owns
[whether a finding needs a plan](file-audit.md#whether-a-finding-needs-a-plan)
and the three seed fields; do not repeat or reapply either rule here.
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
argument order.

## Read first

1. Every supplied audit report with its vet reports and any rebuttal report.
2. Any stored seeds the audits received, as read-only context.
3. The audited source file and every `file:line` place the findings name, so
   every grouping rests on the code and not on report summaries alone.

## Grouping

1. Put two or more findings in one group only when they name the same cause in
   the code. Keep findings with the same wrong outcome from two different causes
   as separate entries.
2. Include every finding from every supplied audit report in exactly one merged
   entry, including findings a report's review dropped, revised, referred or
   contested. Drop nothing.
3. A finding with no partner in another report becomes its own entry and passes
   through as its review left it.
4. For every group that joins two or more findings, write one or two sentences
   explaining why they share one cause in the code. Name the `file:line` places
   each joined finding gives, and state what you read in the code and what you
   inferred. Without this reason, a wrong grouping can fold two faults into one
   entry and lose a seed unseen. Case:
   [`file-audit-merge-reason`](../../../../../plan/CASES.md#file-audit-merge-reason).

## Merged entries

Number the merged entries in order (1, 2, ...) and list every report finding
each entry joins. Build each entry from its joined findings:

1. **Tier.** Take the highest implementation tier that a report's review left on
   the fault (`A` highest, `D` lowest).
2. **Correction or seed fields.** Take the entry's wording and its correction or
   seed fields from one joined report's finding, as that report's review left
   them. When any joined finding was not dropped by its review, choose from
   those surviving findings. Write no new finding, no new correction and no seed
   fields of your own.
3. **Two plan answers.** When a group's surviving findings gave different plan
   answers, take the correction of a surviving finding that needs no plan, as
   its review left it. When every joined finding was dropped and they gave
   different plan answers, take a dropped finding that needs no plan. Leave
   choosing between fixing and storing a seed to the user. If the user stores it
   as a seed, the fix writes the seed fields under
   [file-audit.md#fix](file-audit.md#fix).

## Boundaries of this phase

1. Decide no contest, split or referral and name no winner. Every such item goes
   to the user even when this session shares a model with an auditor.
2. Never ask again whether a finding needs a plan and never change any report's
   plan answer.
3. Name no question for the user. The runner derives every question for the
   ruling wait from your groups and from each joined finding's stored reviews
   and plan answer.

Return the completed merge in the supplied schema under
[Runner result](../../../references/round-protocol.md#runner-result).
