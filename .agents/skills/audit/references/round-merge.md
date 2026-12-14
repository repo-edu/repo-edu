---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
---

# Round merge workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

You are merging the reviewed audit reports of one planning, implementation or
commit-series round into a single numbered list of faults. This is a read-only
phase: change no file, write no report file yourself, run no command that
writes, commit nothing and start no dev server, build or test run.

[round-protocol.md](../../../references/round-protocol.md) owns finding tiers
and runner results.
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
argument order.

## Read first

1. Every supplied audit report with its vet reports, any rebuttal report and any
   ruler report.
2. The underlying plan text or source files at the places the findings name,
   only as needed to verify whether findings share one cause so every grouping
   rests on the audited material and not on report summaries alone.

## Grouping

1. Put two or more findings in one group only when they name the same cause in
   the audited plan or code. Keep findings with the same wrong outcome from two
   different causes as separate entries.
2. Include every finding from every supplied audit report in exactly one merged
   entry, including findings a report's review or ruler dropped, revised,
   referred or contested. Drop nothing.
3. A finding with no partner in another report becomes its own entry and passes
   through as its review left it.
4. For every group that joins two or more findings, write one or two sentences
   explaining why they share one cause. Name the places each joined finding
   gives, and state what you read in the audited material and what you inferred.
   Without this reason, a wrong grouping can fold two distinct faults into one
   entry and lose one unseen. Case:
   [`file-audit-merge-reason`](../../../../../plan/CASES.md#file-audit-merge-reason).

## Merged entries

Number the merged entries in order (1, 2, ...) and list every report finding
each entry joins. Build each entry from its joined findings:

1. **Tier.** Take the highest tier on the round's own scale (`A` highest, `D`
   lowest) that a report's review or ruler left on the fault. Never promote or
   demote a tier beyond what those reviews left.
2. **Wording and correction.** Take the entry's wording and correction from one
   joined report's finding, as that report's review left them. When any joined
   finding was not dropped by its review or ruler, choose from those surviving
   findings. Write no new finding and no new correction of your own.

## Boundaries of this phase

1. Decide no contest, split or referral and name no winner.
2. Name no question for the user. The runner derives every question for the
   ruling wait from your groups and from each joined finding's stored reviews
   and ruler outcomes.

Return the completed merge in the supplied schema under
[Runner result](../../../references/round-protocol.md#runner-result).
