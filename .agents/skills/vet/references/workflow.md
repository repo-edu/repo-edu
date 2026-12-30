---
reads:
  - ../../../../glossaries/audit-round.md
  - ../../../../../plan/home/claude/commands/simple.md
  - ../../../references/round-protocol.md
  - ../../../references/round-review.md
  - ../../../references/implementation-protocol.md
  - ../../../../../plan/.agents/references/plan-changes.md
  - ../../../../../plan/BOUNDARIES.md
  - ../../../../../plan/GROWTH-PATTERNS.md
---

# Implementation-finding vet workflow

The header's files are part of this workflow (paths relative to this file;
runner supplies them whole; read each once). Apply `simple` to the whole session
and skip its confirm-and-wait step.

Vet the graded findings of an implementation-audit report by any assistant;
never run an audit of your own. Apply **Vet checks** for read-only authority,
panel independence and disallowed axes, and **Runner result** for every ending.

For a file target, follow
[file-audit.md#vet](../../audit/references/file-audit.md#vet). A file target has
no plan, no coverage table and no deferrals. Check each seed's name, scope and
files, drop any finding that repeats a supplied seed and never ask again whether
a finding needs a plan.

## Audit report discovery

[round-protocol.md](../../../references/round-protocol.md) owns evidence, tiers,
ratings and runner results;
[round-review.md](../../../references/round-review.md) owns verdict meanings;
[Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing) owns
argument order. Read judged repos and heads from the audit report opening.

If an audited head differs from current `HEAD`, follow
[Head drift](../../../references/round-review.md#head-drift) before vetting and
state what moved. If the moved tree already resolved a defect, drop the finding
and name the resolving commit.

## Axes

Check each finding on three axes, in order.

### 1. Authorised

Drop findings on excluded
[completed-commit metadata](../../../references/round-protocol.md#completed-commit-metadata).
Classify remaining findings:

- **Shipped code defect**: wrong code or below repo standards (ordinary; needs
  no further authority).
- **Exposed plan text defect**: stays graded under **Shared implementation
  forms**.
- **Correct plan departure**: belongs in the coverage table as `deviated`. Drop
  a finding on the departure itself; a missing reason must pass
  [Judging deviations](../../../references/implementation-protocol.md#judging-deviations)
  with a concrete maintenance problem and a correction that repairs its live owner.
- **Unreached work**: belongs in the coverage table as `incomplete`. Drop it.
- **Reopening a settled plan decision**: quote the plan decision, name the
  evidence and judge its seriousness. Correctness or quality evidence can reopen
  it; taste never does. Verdict rules decide accept versus user ruling.
- **New machinery no boundary asks for**: check supplied boundaries and growth
  patterns. Check its trade under axis 3 instead of authoring a competing price.
  Cost choices go to the user only when real under
  [Real choices](../../../references/round-protocol.md#real-choices).

### 2. Grounded

Verify every load-bearing claim against its source yourself; never trust audit
report quotes or paraphrases:

- Read the named file end to end and its covering test (if code).
- Read the plan in `../plan` for the relied-upon decision and the governing
  `CLAUDE.md` in every invoked repo.
- Read targeted commit bodies for a missing departure reason (absence alone is
  not a defect).
- Run a check or test only read-only and only when a claim rests on it (such as
  `pnpm --filter <package> test`); never run writing commands.

A behaviour claim is grounded only if you can point at the code producing it. A
claim about recorded work follows premise kinds in
[Finding explanations](../../../references/round-protocol.md#finding-explanations):
check named records or code; if none are named, flag the conjecture and strip it
before grading. When a correction removes or contradicts evidence in the plan or
code, verify the finding answers that evidence.

Before checking ratings, apply the trigger check in
[What a round raises](../../../references/round-protocol.md#what-a-round-raises).
Independently verify each runtime path against the sources, including how
any state the auditor supplied can arise. Use `Drop` if nothing stands and
`Revise` if what remains changes what should land.

### 3. Fix follows

Verify the correction fits the defect:

- **Too wide**: goes past what the defect needs, inflating tier from the ask.
  Return `Revise` with the smaller fix.
- **Too narrow**: patches one site of a multi-site defect. Return `Revise`
  fixing the cause across affected sites, recommending a structural change for a
  structural cause.

Follow **History reads**. Verify the consequence holds at the claimed tier under
[implementation tiers](../../../references/round-protocol.md#implementation-tiers)
(wrong behaviour or rework/re-derivation cost; prose may carry it without a
separate trace). Drop any finding whose trace ships the same behaviour.

Check ratings for one question: do they put the finding in a raised cell of
[What a round raises](../../../references/round-protocol.md#what-a-round-raises)?
Verify reach (can an end user meet it?), every non-`ordinary` condition and
independence count under
[Reach and complexity](../../../references/round-protocol.md#reach-and-complexity)
and harm level from what puts the person back. Apply
[Vet checks](../../../references/round-review.md#vet-checks) to trades and
ratings and [Vet verdicts](../../../references/round-review.md#vet-verdicts) to
rating disagreements.

## Verdicts

Use [Vet verdicts](../../../references/round-review.md#vet-verdicts) for verdict
meanings and schema delivery. Use
**Changes to what a plan holds** in `../plan/.agents/references/plan-changes.md`
for findings reopening a plan decision (its comparison and settlement rules).

## Cross-repo findings

Vet cross-repo findings on all three axes. Also verify each traces to files
inspected in this round or a user answer in this round's discussion (otherwise
`Drop`) and matches
[Shared implementation forms](../../../references/implementation-protocol.md#shared-implementation-forms).

## Coverage table

The table follows opening metadata with one row per in-scope step or named
commit (never per decision or claim). Do not re-audit it: check a row only when
a finding depends on it (finding should be a row or vice versa). Missing
decision or claim rows do not show missing inspection.
