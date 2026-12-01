# Writing a ruling

A fix session or implementation worker writes a ruling only for an open decision
met during its own work (the runner asks the questions the reviews leave before the fix).
Write to the supplied ruling path
([Phase routing](../../../../tools/audit-round/CLAUDE.md#phase-routing)) and
return under
[Runner result](../../../references/round-protocol.md#runner-result). Review
clarity in this same session; no editing pass follows. The user answers via
`/ruling` or `$ruling`, which reads this document whole under
[Answering a ruling](answer.md).

## Scope

Cover only decisions left open by current work. Never reopen settled findings,
winners or choices settled before the fix under
[Reconciliation](../../../references/round-review.md#reconciliation), add
findings or change agreed verdicts. State uncertainty inside an item if current
code contradicts its evidence.

## Reading order

Every judging session (ruling writer, ruling chat and ruler) works each open
item in five steps:

1. List every point on which sides differ (audit report, vetters and rebuttal
   for a contest or split; option claims for a choice or worker question).
2. List the sources that can settle each point: every source named plus the
   governing text (plan decision or step, boundary, doctrine rule, or code and
   covering test).
3. Open each source in this session (tool call or runner-supplied whole file; do
   not re-open sources already read while grounding) and read enough around the
   named part to judge. Quotes in reports or rulings are not sources. The ruler
   also follows
   [Ruler duties](../../../references/round-review.md#ruler-duties).
4. Record per point: each side's claim, opened source and place, passage read
   and what it settles.
5. Conclude from that record alone. Mark unchecked claims as unchecked; they
   support no conclusion.

## Evidence record

Include the evidence record (steps 1 to 4 above) before each open item's
recommendation. It is free prose or a list (unparsed). Plain choices with no
disputed facts still include a short record naming their sources and noting no
dispute. Example form:

```text
Point 1: whether a deferral citation can use an abbreviated commit ID.
- Audit report: the reader accepts six characters.
- Vetter abx: the reader requires the full ID.
- Opened: .agents/references/round-grammar.md, Common terminals.
- Read: "An `<applies-token>` keeps the full commit ID and resolves it exactly".
- Settles: the citation requires the full ID, so vetter abx is right.

Point 2: whether a past round wrote an abbreviated citation.
- Rebuttal: two rounds did.
- Unchecked: the rebuttal names no round, and no source this
  session opened shows one.
```

Without the record, a ruling repeats report quotes without showing what the
writer opened. Case:
[`ruling-evidence-record`](../../../../../plan/CASES.md#ruling-evidence-record).

## Length and voice

Use simple words and scale length to the decision; avoid padded or repetitive
sections. Explain what the user sees and does, and describe code changes by what
they keep track of and enforce. Include paths or identifiers only when needed to
locate evidence, and expand unfamiliar terms on first use.

## Contents

Use a short title naming the audited scope or step. Keep finding numbers in a
fix so replies can cite them. Each item covers:

1. The decision and why it needs the user's answer.
2. Viable alternatives and material differences (do not invent disadvantages).
3. The [Evidence record](#evidence-record).
4. One recommendation, its reason and any material tradeoff.
5. A short suggested answer.

Price every request under
[Mechanism cases](../../../references/round-protocol.md#mechanism-cases).
Explain changes to owners, state or rules when relevant, and include finding
context needed to decide (full findings stay in the transcript).

## Review and replies

Verify the ruling stands alone, keeps settled matters settled, carries an
evidence record per item, uses no unchecked claim in recommendations and asks
only real choices under
[Real choices](../../../references/round-protocol.md#real-choices) (apply and
drop any item that section settles). Fix unclear or unsupported claims before
returning.

After a user reply, answer questions first. If a decision stays open, replace
the ruling with current choices and return `needs-ruling` again. Carry resolved
choices forward without re-asking. Use **Runner result** for required write
failures. Finished work needs no ruling file.
